'use strict';

const actions    = require( 'desk-base' ),
	  { parse }  = require('basic-auth'),
      compress   = require( 'compression' ),
      crypto     = require( 'crypto' ),
      directory  = require( 'serve-index' ),
      express    = require( 'express' ),
      formidable = require( 'formidable' ),
      fs         = require( 'fs-extra' ),
      http       = require( 'http' ),
      https      = require( 'https' ),
      path       = require( 'path' ),
      pty        = require( 'node-pty' ),
      socketIO   = require( 'socket.io' );
const { test } = require('shelljs');

const certificateFile = path.join( __dirname, "certificate.pem" ),
      deskDir         = actions.getRootDir(),
      homeURL         = process.env.DESK_PREFIX ? ( "/" + process.env.DESK_PREFIX + "/" ) : '/',
      localOnly       = !!process.env.DESK_LOCAL_ONLY,
      port            = process.env.PORT || 8080,
      passwordFile    = path.join( deskDir, "password.json" ),
      privateKeyFile  = path.join( __dirname, "privatekey.pem" ),
      uploadDir       = path.join( deskDir, 'upload' ) + '/',
      cookieOptions   = { maxAge : 365 * 24 * 3600 * 1000 },
      authCookie      = 'deskAuth',
      socketPath      = path.join( homeURL, 'socket.io' );

process.title = "desk";
let id = { username : process.env.USER, password : "password" };
fs.mkdirsSync( deskDir );
fs.mkdirsSync( uploadDir );
actions.include( __dirname + '/extensions' );

function authenticate ( authorization ) {

	if ( id.username === undefined ) return true;
	const { name, pass } = parse( authorization );

	const shasum256 = crypto.createHash( 'sha256' );
	shasum256.update(pass);
	const sha256 = shasum256.digest( 'hex' );

	//If the hash of the password is calculated with SHA-1 then we change it
	if ( id.sha) {
		const pass1 = pass;
    	const shasum1  = crypto.createHash( 'sha1' );
		shasum1.update( pass1 );
		const sha1 = shasum1.digest( 'hex' );
 	    if ( !name || !pass ||  name !== id.username ||  sha1 !== id.sha ) { throw new Error( 'bad auth' );}
		// We verify that the logins are correct before deleting and addind the hash 256
		else if (name && pass && name == id.username && sha1 == id.sha) {
			delete id.sha;
			id.sha256 = sha256;
			saveId();
		};
	//
	} else {
		if ( !name || !pass ||  name !== id.username ||  sha256 !== id.sha256 )  { throw new Error( 'bad auth' )};
	}


}

// detect loopback addresses : 127.0.0.0/8, IPv4-mapped and IPv6 loopback (::1)
function isLoopback ( ip ) {

	if ( !ip ) return false;
	const address = String( ip ).toLowerCase();
	return address.startsWith( '127.' ) || address.startsWith( '::ffff:127.' ) || address === '::1';

}

// "local only" mode : only accept clients connecting from the same machine.
// x-forwarded-for is only trusted when the direct connection itself comes from
// a same-machine (loopback) proxy, so a remote client cannot spoof it.
function isLocalClient ( remoteAddress, headers ) {

	if ( !isLoopback( remoteAddress ) ) return false;
	const forwarded = headers && headers[ 'x-forwarded-for' ];
	if ( !forwarded ) return true;
	const client = String( forwarded ).split( ',' )[ 0 ].trim();
	return isLoopback( client );

}

const app = express()
	.use( ( req, res, next ) => {

		if ( localOnly && !isLocalClient( req.socket.remoteAddress, req.headers ) ) {

			return res.sendStatus( 403 );

		}

		if ( publicDirs[ req.path.slice( homeURL.length ).split( '/' )[ 0 ] ] ) {

			return next();

		}

		try {

			authenticate( req.headers.authorization );
			res.cookie( 'homeURL', homeURL, cookieOptions );
			if ( id.username !== undefined ) res.cookie( authCookie, authCookieValue(), {
				...cookieOptions, httpOnly : true, sameSite : 'lax', path : socketPath } );
			return next();

		} catch ( e ) {

			res.cookie( 'homeURL', homeURL, cookieOptions );
			res.setHeader( 'WWW-Authenticate', `Basic realm="desk${homeURL}"` );
			res.sendStatus( 401 );

		}

	} )
	.use( compress( { filter : ( req, res ) => {

		// Express serves .vtk files as "application/octet-stream", which the
		// default compressible() check rejects, so they would always be sent
		// uncompressed. Keep the default behaviour and additionally allow HTTP
		// compression (gzip/deflate/br) for VTK files.
		return compress.filter( req, res ) || /\.vtk$/i.test( req.path );

	} } ) )
	.set( 'trust proxy', true )
	.use( express.urlencoded( { limit : '10mb', extended : true } ) )
	.post( path.join( homeURL, '/upload' ), ( req, res ) => {

		if ( !actions.getSettings().permissions ) return;
		let outputDir = null, relDir = null;
		const files = [];
		const form = new formidable.IncomingForm( {
			uploadDir, maxFileSize : 200 * 1024 * 1024 * 1024 } );

		form.parse( req, function( err, fields, files ) {

			try {

				relDir = path.normalize( decodeURIComponent( fields.uploadDir || '' ) );
				outputDir = path.join( deskDir, relDir );

			} catch ( e ) {

				log( "upload error : bad uploadDir : " + e );
				outputDir = null;

			}

		} );

		form.on( 'file', ( name, file ) => files.push( file ) );

		form.on( 'error', ( err ) => log( "upload error : " + err ) );

		form.on( 'end', async () => {

			const length = files.length;
			if ( !length ) return res.end();

			if ( !outputDir ) {

				log( "upload error : no valid uploadDir" );
				return res.status( 400 ).send( 'invalid upload directory' );

			}

			// reject uploads escaping the exposed data dirs
			const parts = relDir.split( '/' );
			if ( !relDir || relDir.startsWith( '/' ) || parts.includes( '..' ) ) {

				log( "upload error : path not allowed : " + relDir );
				return res.status( 400 ).send( "path " + relDir + " not allowed" );

			}

			try {

				await actions.validatePathAsync( parts[ 0 ] );

			} catch ( e ) {

				log( "upload error : " + e );
				return res.status( 400 ).send( String( e ) );

			}

			while ( files.length ) {

				const file = files.pop();
				log( "file : " + file.filepath.toString() );
				const fullName = path.join( outputDir, file.originalFilename );
				let newFile, index = 0;

				do {

					newFile = fullName + ( index > 0 ? "." + index : "" );
					index++

				} while ( await fs.exists( newFile ) )

				await fs.move( file.filepath.toString(), newFile );
				log( "uploaded to " +  newFile );

			}

			if ( length ) res.send( 'file(s) uploaded successfully' );

		} );

	} )
	.use( homeURL, express.static( __dirname + '/node_modules/desk-ui/compiled/dist' ),
		express.static( deskDir, { dotfiles : "allow" } ), directory( deskDir ) );

let server, baseURL = "http://";

if ( fs.existsSync( privateKeyFile ) && fs.existsSync( certificateFile ) ) {

	server = https.createServer( {

		key: fs.readFileSync( privateKeyFile ),
		cert: fs.readFileSync( certificateFile )

	}, app );

	baseURL = "https://";

} else {

	server = http.createServer( app );

}

const io = socketIO( server, { path : socketPath,
	maxHttpBufferSize : 1e8 } );

function log ( message ) {

	console.log( message );
	if ( io ) io.emit( "log", message );

}

log( "Start : " + new Date().toLocaleString() );
if ( localOnly ) log( "local only : only clients from the same computer are allowed" );

let publicDirs = {};

function updatePublicDirs () {

	const dirs = actions.getSettings().dataDirs;
	publicDirs = {};

	for ( let [ dir, props ] of Object.entries( dirs ) ) {

		if ( props.public ) publicDirs[ dir ] = true;

	}

	if ( Object.keys ( publicDirs ).length ) {

		log( "public data : " + Object.keys( publicDirs ).join(', ') );

	}

}

actions.on( 'actions updated', updatePublicDirs );
updatePublicDirs();

try { id = JSON.parse( fs.readFileSync( passwordFile ) ); }
catch ( e ) {

	log( "error while reading password file : " );
	log( e );

}

if ( id.password ) {

	// convert to secure format
	const shasum = crypto.createHash( 'sha256' );
	shasum.update( id.password );
	id.sha256 = shasum.digest( 'hex' );
	delete id.password;
	saveId();

}

// Add a signing secret used for the auth cookie (kept next to the password
// hash so it survives restarts and password file rewrites).
function saveId () {

	fs.writeFileSync( passwordFile, JSON.stringify( id ) );
	try { fs.chmodSync( passwordFile, '0600' ); } catch ( e ) {}

}

if ( !id.secret ) {

	id.secret = crypto.randomBytes( 32 ).toString( 'hex' );
	saveId();

}

function signAuthValue ( value ) {

	return crypto.createHmac( 'sha256', id.secret ).update( String( value ) ).digest( 'hex' );

}

function authCookieValue () {

	// Signed over both the username and the password hash, so a password
	// change invalidates previously issued auth cookies.
	return id.username + '.' + signAuthValue( id.username + ':' + id.sha256 );

}

function checkAuthCookie ( headers ) {

	// Disabled when no username is configured (auth off).
	if ( id.username === undefined ) return true;

	// Accept if ANY deskAuth cookie in the header is valid (a browser can
	// hold both a stale path=/ cookie and the current path=socket.io one).
	const cookies = ( ( headers && headers.cookie ) || '' ).match(
		new RegExp( '(?:^|;\\s*)' + authCookie + '=(?:"([^"]*)"|([^;]*))', 'g' ) );
	if ( !cookies ) return false;

	for ( let c of cookies ) {

		c = c.split( '=' ).slice( 1 ).join( '=' ).replace( /^"(.*)"$/, '$1' );
		const value = decodeURIComponent( c );
		const i = value.lastIndexOf( '.' );
		if ( i < 0 ) continue;

		const user = value.slice( 0, i ), mac = value.slice( i + 1 );
		if ( user !== id.username ) continue;

		const expected = Buffer.from( signAuthValue( user + ':' + id.sha256 ) );
		const actual = Buffer.from( mac );
		if ( actual.length === expected.length && crypto.timingSafeEqual( actual, expected ) ) return true;

	}

	return false;

}

function socketAuthorized ( headers ) {

	try {

		// Cookies are the only credential browsers attach to both polling and
		// WebSocket handshakes in every session (Basic auth headers are never
		// sent on ws:// upgrades and may be missing on fresh poll sessions).
		if ( checkAuthCookie( headers ) ) return true;
		authenticate( headers.authorization );
		return true;

	} catch ( e ) { return false; }

}

actions.oldEmit = actions.emit;
actions.emit = ( e, d ) => { io.emit( e, d ); return actions.oldEmit( e, d ) };

io.on( 'connection', socket => {

	try {

		if ( localOnly && !isLocalClient( socket.handshake.address, socket.request.headers ) ) throw new Error( 'not local' );
		if ( !socketAuthorized( socket.request.headers ) ) throw new Error( 'bad auth' );

	} catch ( e ) { return socket.disconnect(); }

	const ip = ( socket.client.conn.request.headers[ 'x-forwarded-for' ]
		|| socket.handshake.address ).split( ":" ).pop();

	log( new Date().toString() + ': connect : ' + ip );
	socket.emit( "actions updated", actions.getSettings() );

	socket.on( 'disconnect', () => log( new Date().toString() + ': disconnect : ' + ip ) )
		.on( 'action', action => actions.execute( action ) )
		.on( 'setEmitLog', log => actions.setEmitLog( log ) )
        .on( 'checkPassword', (currPass) => {
            const shasum = crypto.createHash( 'sha256' );
			shasum.update( currPass );
            const isCorrect = shasum.digest( 'hex' ) === id.sha256;
            socket.emit('checkPasswordResult', isCorrect );
        })
		.on( 'password', password => {

			const shasum = crypto.createHash( 'sha256' );
			shasum.update( password );
			id.sha256 = shasum.digest( 'hex' );
			saveId();

		} );

} );

const terms = {};

if ( actions.getSettings().permissions ) io.of( '/xterm' ).on( 'connection', socket => {

	try {

		if ( localOnly && !isLocalClient( socket.handshake.address, socket.request.headers ) ) throw new Error( 'not local' );
		if ( !socketAuthorized( socket.request.headers ) ) throw new Error( 'bad auth' );

	} catch ( e ) { return socket.disconnect(); }

	socket.on( 'newTerminal', function( options, cb ) {

		if ( terms[ options.name ] ) return;
		log( "new terminal : " + options.name );
		io.of( '/xterm' + options.name ).on( 'connection', socket => {

			if ( localOnly && !isLocalClient( socket.handshake.address, socket.request.headers ) ) return socket.disconnect();

			const term = pty.spawn(process.platform === 'win32' ? 'cmd.exe' : 'bash', [], {

				name: 'xterm-color',
				cols: 80,
				rows: 24,
				cwd: process.env.HOME,
				env: process.env

			} );

			term.on('data', data => {

				try { socket.send( data ); }
				catch ( ex ) { console.warn( ex ); }

			} );

			terms[ options.name ] = true;

			socket.on( 'resize', size => term.resize( size.nCols, size.nRows ) )
				.on( 'message', msg => term.write(msg) )
				.on( 'disconnect', async () => {

					term.kill();
					const name = '/xterm' + options.name;
					io.of( name ).removeAllListeners();
					io._nsps.delete( name );// Remove from the server namespaces
					log( "namespaces : " + Array.from( io._nsps.keys() ).join( ',' ) );
					delete terms[ options.name ];

				} );

		} );

		if ( cb ) cb();

	} );

} );

server.listen( port );
log ( "server running : " + baseURL + "localhost:" + port + homeURL );

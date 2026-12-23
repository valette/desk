'use strict';

const actions    = require( 'desk-base' ),
      agentKeys  = require( './lib/agent-keys.js' ),
      { createAgentRouter } = require( './lib/agent.js' ),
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
      agentDisabledByEnv = !!process.env.DESK_NO_AGENT,
      agentJsonFile   = path.join( __dirname, 'agent/agent.json' ),
      localOnly       = !!process.env.DESK_LOCAL_ONLY,
      port            = process.env.PORT || 8080,
      passwordFile    = path.join( deskDir, "password.json" ),
      privateKeyFile  = path.join( __dirname, "privatekey.pem" ),
      uploadDir       = path.join( deskDir, 'upload' ) + '/',
      cookieOptions   = { maxAge : 365 * 24 * 3600 * 1000 },
      authCookie      = 'deskAuth',
      socketPath      = path.join( homeURL, 'socket.io' );

let agentIncluded = false;
let agentRouter = null;

function isAgentEnabled () {

	if ( agentDisabledByEnv ) return false;
	const settings = actions.getSettings() || {};
	return settings.agent !== false;

}

function getAgentRouter () {

	if ( !agentRouter ) {

		agentRouter = createAgentRouter( {
			actions,
			agentKeys,
			deskDir,
			homeURL,
			socketPath,
			deskUiDir : path.join( __dirname, 'node_modules/desk-ui' )
		} );

	}
	return agentRouter;

}

process.title = "desk";
let id = { username : process.env.USER, password : "password" };
fs.mkdirsSync( deskDir );
fs.mkdirsSync( uploadDir );
actions.include( __dirname + '/extensions' );
if ( isAgentEnabled() ) {

	agentIncluded = true;
	actions.include( agentJsonFile );

}

// Temporary access key support : an optional short-lived key usable instead of
// the username/password pair for a session. Issued/revoked at will by the
// authenticated web client (socket event "accessKey"), accepted as
// "Authorization: Bearer <key>" on HTTP requests and socket handshakes, or as
// a "?token=<key>" query parameter that bootstraps the usual auth cookie.
// Only the SHA-256 hash of the key is persisted in password.json (the plaintext
// key is returned exactly once, at issue time), so a file copy is not a usable
// credential. Inactive when no key is configured.
function sha256hex ( value ) {

	return crypto.createHash( 'sha256' ).update( String( value ) ).digest( 'hex' );

}

function tokenMatches ( candidate ) {

	if ( !id.tokenHash || !candidate ) return false;
	if ( id.tokenExpiry && Date.now() > id.tokenExpiry ) return false;
	const a = Buffer.from( sha256hex( candidate ) ),
	      b = Buffer.from( String( id.tokenHash ) );
	return a.length === b.length && crypto.timingSafeEqual( a, b );

}

function accessKeyStatus () {

	if ( !id.tokenHash ) return { status : 'inactive' };
	const remainingMs = ( id.tokenExpiry || 0 ) - Date.now();
	if ( remainingMs <= 0 ) return { status : 'expired', expiresAt : id.tokenExpiry };
	return { status : 'active', expiresAt : id.tokenExpiry, remainingMs };

}

const SECRET_FILES = new Set( [ 'password.json', 'agent-keys.json', 'agent-keys.log' ] );
const AGENT_DIRS   = new Set( [ 'apidata', 'desk-ui-docs', 'agent-ui' ] );

function normalizedRelPath ( reqPath ) {

	let decoded = reqPath;
	try { decoded = decodeURIComponent( reqPath ); } catch ( e ) {}
	const norm = path.posix.normalize( decoded );
	const stripped = norm.startsWith( homeURL ) ? norm.slice( homeURL.length ) : norm.replace( /^\/+/, '' );
	return stripped.replace( /^\/+/, '' );

}

function resolveToken ( candidate ) {

	if ( !isAgentEnabled() ) return null;
	if ( tokenMatches( candidate ) ) {

		return { kind : 'token', keyId : 'legacy', hash : id.tokenHash, expiry : id.tokenExpiry };

	}
	return agentKeys.verifyToken( candidate );

}

function authenticate ( authorization ) {

	if ( id.username === undefined ) return { kind : 'user' };

	if ( typeof authorization === 'string' && /^Bearer /i.test( authorization ) ) {
		if ( !isAgentEnabled() ) throw new Error( 'bad auth' );
		const tok = resolveToken( authorization.slice( 7 ).trim() );
		if ( tok ) return tok;
		throw new Error( 'bad auth' );
	}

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

	return { kind : 'user' };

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
	const parts = String( forwarded ).split( ',' ).map( s => s.trim() ).filter( Boolean );
	if ( !parts.length ) return true;
	// Use the last hop (appended by the same-machine proxy), not the first
	// client-supplied entry which a remote client can spoof.
	return isLoopback( parts[ parts.length - 1 ] );

}

const app = express()
	.use( ( req, res, next ) => {

		if ( localOnly && !isLocalClient( req.socket.remoteAddress, req.headers ) ) {

			return res.sendStatus( 403 );

		}

		// Reject malformed encodings and path traversal segments before any
		// authorization or static-file check.
		let decodedPath;
		try {

			decodedPath = decodeURIComponent( req.path );

		} catch ( e ) {

			return res.sendStatus( 400 );

		}
		if ( decodedPath.replace( /\\/g, '/' ).split( '/' ).includes( '..' ) ) {

			return res.sendStatus( 400 );

		}

		// Never expose server secret files over HTTP, even to authenticated users.
		const relPath = normalizedRelPath( req.path );
		if ( SECRET_FILES.has( relPath.toLowerCase() ) ) {

			return res.sendStatus( 403 );

		}

		// Allow switching back from a token session (or user session) by
		// clearing the deskAuth cookie before auth middleware runs.
		if ( req.method === 'GET' && req.path === path.join( homeURL, 'logout' ) ) {

			res.setHeader( 'Referrer-Policy', 'no-referrer' );
			res.clearCookie( authCookie, { httpOnly : true, sameSite : 'lax', path : homeURL, secure : !!req.secure } );
			return res.redirect( 302, homeURL );

		}

		const topDir = relPath.split( '/' )[ 0 ];
		if ( Object.prototype.hasOwnProperty.call( publicDirs, topDir ) ) {

			res.setHeader( 'Referrer-Policy', 'no-referrer' );
			return next();

		}

		// Never leak the current URL (which may carry a ?token= bootstrap key)
		// through the Referer header of subsequent same-origin or cross-origin
		// requests.
		res.setHeader( 'Referrer-Policy', 'no-referrer' );

		// Cookies are only marked Secure when the client is actually on HTTPS
		// (direct TLS via privatekey.pem, or terminated at a reverse proxy,
		// which "trust proxy" surfaces through req.secure).
		const secureCookies = { ...cookieOptions, secure : !!req.secure };
		const homeURLCookie = { ...secureCookies, path : homeURL };

		try {

			// A temporary access key may be passed as ?token=<key>. Check it
			// before any existing cookie so a fresh URL token always replaces
			// a stale deskAuth cookie, then 302-strip it on HTML requests.
			const queryToken = req.query && req.query.token;
			const queryAuth = isAgentEnabled() ? resolveToken( queryToken ) : null;
			if ( queryAuth ) {

				req._deskAuth = queryAuth;
				req._deskAuthMethod = 'query';
				res.cookie( 'homeURL', homeURL, homeURLCookie );
				if ( id.username !== undefined ) res.cookie( authCookie, tokenAuthCookieValue( queryAuth ), {
					...secureCookies, httpOnly : true, sameSite : 'lax', path : homeURL } );

				if ( /text\/html/i.test( req.headers.accept || '' ) ) {

					const clean = new URL( req.originalUrl, 'http://desk' );
					clean.searchParams.delete( 'token' );
					return res.redirect( 302, clean.pathname + clean.search + clean.hash );

				}
				return next();

			}

			// The auth cookie (set on any successful authentication) is
			// accepted for every path, so a single login covers the web UI,
			// data dirs and the socket — no repeated Basic prompts.
			const cookieAuth = checkAuthCookie( req.headers );
			if ( cookieAuth ) {

				req._deskAuth = cookieAuth;
				req._deskAuthMethod = 'cookie';
				res.cookie( 'homeURL', homeURL, homeURLCookie );
				if ( req.query && req.query.token && /text\/html/i.test( req.headers.accept || '' ) ) {

					const clean = new URL( req.originalUrl, 'http://desk' );
					clean.searchParams.delete( 'token' );
					return res.redirect( 302, clean.pathname + clean.search + clean.hash );

				}
				return next();

			}

			const auth = authenticate( req.headers.authorization );
			req._deskAuth = auth;
			req._deskAuthMethod = 'header';
			res.cookie( 'homeURL', homeURL, homeURLCookie );
			if ( id.username !== undefined ) {
				const cookieVal = auth.kind === 'token' ? tokenAuthCookieValue( auth ) : authCookieValue();
				res.cookie( authCookie, cookieVal, {
					...secureCookies, httpOnly : true, sameSite : 'lax', path : homeURL } );
			}
			return next();

		} catch ( e ) {

			res.cookie( 'homeURL', homeURL, homeURLCookie );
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
	.set( 'trust proxy', 'loopback' )
	.use( express.urlencoded( { limit : '10mb', extended : true } ) )
	.post( path.join( homeURL, '/upload' ), ( req, res ) => {

		if ( !actions.getSettings().permissions ) return res.sendStatus( 403 );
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
				const safeName = path.basename( String( file.originalFilename || 'upload' ).replace( /\\/g, '/' ) );
				if ( !safeName || safeName === '.' || safeName === '..' ) {

					log( "upload error : invalid filename : " + file.originalFilename );
					await fs.remove( file.filepath.toString() ).catch( () => {} );
					return res.status( 400 ).send( 'invalid filename' );

				}
				const fullName = path.join( outputDir, safeName );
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
	.use( path.join( homeURL, 'agent' ), ( req, res, next ) => {

		if ( !isAgentEnabled() ) return res.sendStatus( 404 );
		return getAgentRouter()( req, res, next );

	} )
	.use( homeURL,
		express.static( __dirname + '/node_modules/desk-ui/compiled/dist' ),
		( req, res, next ) => {

			if ( !isAgentEnabled() && AGENT_DIRS.has( normalizedRelPath( req.path ).split( '/' )[ 0 ] ) ) {

				return res.sendStatus( 404 );

			}
			// Ensure edited client scripts (?script=<dataDir>/<path>.js) always revalidate
			if ( /\.js$/i.test( req.path ) ) res.setHeader( 'Cache-Control', 'no-cache' );
			next();

		},
		express.static( deskDir, { dotfiles : "deny" } ),
		directory( deskDir ) );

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

let publicDirs = Object.create( null );

function updatePublicDirs () {

	const dirs = actions.getSettings().dataDirs;
	publicDirs = Object.create( null );

	for ( let [ dir, props ] of Object.entries( dirs ) ) {

		if ( props && props.public ) publicDirs[ dir ] = true;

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

if ( id.token && !id.tokenHash ) {

	// migrate a legacy plaintext access key to its hash (never persisted as-is)
	id.tokenHash = sha256hex( id.token );
	delete id.token;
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

function tokenAuthCookieValue ( auth ) {

	// Signed over the live key hash and expiry, so revoking or expiring the
	// access key immediately invalidates bootstrapped cookie sessions.
	const keyId = ( auth && auth.keyId ) || 'legacy';
	const hash = ( auth && auth.hash ) || '';
	const expiry = ( auth && auth.expiry ) || 0;
	return 'token:' + keyId + '.' + signAuthValue(
		'token:' + keyId + ':' + hash + ':' + expiry );

}

function checkAuthCookie ( headers ) {

	// Disabled when no username is configured (auth off).
	if ( id.username === undefined ) return { kind : 'user' };

	// Accept if ANY deskAuth cookie in the header is valid (a browser can
	// hold both a stale path=/ cookie and the current path=homeURL one).
	const cookies = ( ( headers && headers.cookie ) || '' ).match(
		new RegExp( '(?:^|;\\s*)' + authCookie + '=(?:"([^"]*)"|([^;]*))', 'g' ) );
	if ( !cookies ) return false;

	for ( let c of cookies ) {

		c = c.split( '=' ).slice( 1 ).join( '=' ).replace( /^"(.*)"$/, '$1' );
		const value = decodeURIComponent( c );
		const i = value.lastIndexOf( '.' );
		if ( i < 0 ) continue;

		const principal = value.slice( 0, i ), mac = value.slice( i + 1 );
		const actual = Buffer.from( mac );

		if ( principal.startsWith( 'token:' ) ) {

			if ( !isAgentEnabled() ) continue;
			const keyId = principal.slice( 6 );
			let live;
			if ( keyId === 'legacy' ) {

				if ( !id.tokenHash ) continue;
				if ( id.tokenExpiry && Date.now() > id.tokenExpiry ) continue;
				live = { hash : id.tokenHash, expiry : id.tokenExpiry || 0 };

			} else {

				const entry = agentKeys.getKeyById( keyId );
				if ( !entry || agentKeys.isExpired( entry ) ) continue;
				live = {
					hash : entry.hash,
					expiry : entry.expiry || 0,
					label : entry.label || ''
				};

			}
			const expected = Buffer.from( signAuthValue(
				'token:' + keyId + ':' + live.hash + ':' + live.expiry ) );
			if ( actual.length === expected.length && crypto.timingSafeEqual( actual, expected ) ) {

				return {
					kind : 'token',
					keyId,
					label : live.label || '',
					hash : live.hash,
					expiry : live.expiry
				};

			}
			continue;

		}

		if ( principal !== id.username ) continue;

		const expected = Buffer.from( signAuthValue( principal + ':' + id.sha256 ) );
		if ( actual.length === expected.length && crypto.timingSafeEqual( actual, expected ) ) return { kind : 'user' };

	}

	return false;

}

function socketAuthorized ( headers ) {

	try {

		// Cookies are the only credential browsers attach to both polling and
		// WebSocket handshakes in every session (Basic auth headers are never
		// sent on ws:// upgrades and may be missing on fresh poll sessions).
		const cookieAuth = checkAuthCookie( headers );
		if ( cookieAuth ) return cookieAuth;
		return authenticate( headers.authorization );

	} catch ( e ) { return false; }

}

actions.oldEmit = actions.emit;
actions.emit = ( e, d ) => { io.emit( e, d ); return actions.oldEmit( e, d ) };

io.on( 'connection', socket => {

	let auth;
	try {

		if ( localOnly && !isLocalClient( socket.handshake.address, socket.request.headers ) ) throw new Error( 'not local' );
		auth = socketAuthorized( socket.request.headers );
		if ( !auth ) throw new Error( 'bad auth' );

	} catch ( e ) { return socket.disconnect(); }

	socket._deskAuth = auth;
	const forwarded = isLoopback( socket.handshake.address )
		&& socket.client.conn.request.headers[ 'x-forwarded-for' ];
	const rawIp = forwarded
		? String( forwarded ).split( ',' ).pop().trim()
		: socket.handshake.address;
	const ip = String( rawIp || '' ).split( ':' ).pop();

	log( new Date().toString() + ': connect : ' + ip + ( auth.kind === 'token' ? ' (token:' + auth.keyId + ')' : '' ) );
	socket.emit( "actions updated", actions.getSettings() );

	socket.on( 'disconnect', () => log( new Date().toString() + ': disconnect : ' + ip ) )
		.on( 'action', action => actions.execute( action ) )
		.on( 'setEmitLog', log => actions.setEmitLog( log ) )
        .on( 'checkPassword', (currPass) => {
			if ( auth.kind === 'token' ) return socket.emit( 'checkPasswordResult', false );
            const shasum = crypto.createHash( 'sha256' );
			shasum.update( currPass );
            const isCorrect = shasum.digest( 'hex' ) === id.sha256;
            socket.emit('checkPasswordResult', isCorrect );
        })
		.on( 'password', password => {

			if ( auth.kind === 'token' ) return log( "ignored password change from token-authenticated socket : " + ip );
			const shasum = crypto.createHash( 'sha256' );
			shasum.update( password );
			id.sha256 = shasum.digest( 'hex' );
			saveId();

		} )
		.on( 'accessKey', ( payload, ack ) => {

			if ( !isAgentEnabled() ) {

				if ( ack ) ack( { error : 'agent access is disabled' } );
				return;

			}

			try {

				if ( !payload || typeof payload !== 'object' ) throw "bad accessKey payload";

				if ( payload.status ) {

					if ( auth.kind === 'token' && auth.keyId !== 'legacy' ) {

						const entry = agentKeys.getKeyById( auth.keyId );
						if ( ack ) ack( entry ? agentKeys.toPublic( entry ) : { status : 'inactive' } );
						return;

					}
					if ( auth.kind === 'user' && payload.keyId && payload.keyId !== 'legacy' ) {

						const entry = agentKeys.getKeyById( payload.keyId );
						if ( ack ) ack( entry ? agentKeys.toPublic( entry ) : { status : 'inactive', keyId : payload.keyId } );
						return;

					}
					if ( ack ) ack( accessKeyStatus() );
					return;

				}

				if ( auth.kind === 'token' ) {

					if ( ack ) ack( { error : 'accessKey management requires password auth' } );
					return;

				}

				if ( payload.list ) {

					if ( ack ) ack( { keys : agentKeys.listKeys(), legacy : accessKeyStatus() } );

				} else if ( payload.revokeAll ) {

					const removed = agentKeys.revokeAll();
					if ( payload.includeLegacy ) {

						delete id.tokenHash;
						delete id.tokenExpiry;
						saveId();
						disconnectTokenSockets();

					} else {

						for ( const s of allTokenSockets() ) {

							if ( s._deskAuth.keyId !== 'legacy' ) s.disconnect( true );

						}

					}
					if ( ack ) ack( { status : 'revoked', removed } );

				} else if ( payload.revoke ) {

					if ( payload.keyId && payload.keyId !== 'legacy' ) {

						const removed = agentKeys.revokeKey( payload.keyId );
						disconnectTokenSockets( payload.keyId );
						if ( ack ) ack( { status : 'revoked', keyId : payload.keyId, removed } );

					} else {

						delete id.tokenHash;
						delete id.tokenExpiry;
						saveId();
						disconnectTokenSockets( 'legacy' );
						if ( ack ) ack( { status : 'revoked' } );

					}

				} else if ( payload.issue !== undefined ) {

					const isMulti = payload.label !== undefined || !!payload.multi;

					if ( isMulti ) {

						const created = agentKeys.issueKey( {
							hours : payload.issue !== undefined ? payload.issue : ( payload.hours !== undefined ? payload.hours : 2 ),
							label : payload.label
						} );
						log( "agent key issued : " + created.keyId );
						// the key is returned once, at issue time only
						if ( ack ) ack( { ...created, agentURL : homeURL + 'agent?token=' + created.token } );

					} else {

						const hours = Math.min( 24 * 30, Math.max( 1 / 60, Number( payload.issue ) || 2 ) );
						const token = crypto.randomBytes( 32 ).toString( 'hex' );
						id.tokenHash = sha256hex( token );
						id.tokenExpiry = Date.now() + hours * 3600 * 1000;
						saveId();
						disconnectTokenSockets( 'legacy' );
						log( "access key issued : expiry " + new Date( id.tokenExpiry ).toString() );
						// the key is returned once, at issue time only
						if ( ack ) ack( { ...accessKeyStatus(), token } );

					}

				} else {

					if ( ack ) ack( { error : "send {issue:hours}, {revoke:true}, {revokeAll:true}, {list:true} or {status:true}" } );

				}

			} catch ( e ) { if ( ack ) ack( { error : String( e ) } ); }

		} );

} );

const terms = {};

function allTokenSockets () {

	const out = [];
	const namespaces = [ io.sockets, io.of( '/xterm' ) ];
	for ( const name of Object.keys( terms ) ) namespaces.push( io.of( '/xterm' + name ) );
	for ( const nsp of namespaces ) {

		for ( const s of nsp.sockets.values() ) {

			if ( s._deskAuth && s._deskAuth.kind === 'token' ) out.push( s );

		}

	}
	return out;

}

function disconnectTokenSockets ( keyId ) {

	for ( const s of allTokenSockets() ) {

		if ( !keyId || s._deskAuth.keyId === keyId ) s.disconnect( true );

	}

}

function syncAgentState () {

	const enabled = isAgentEnabled();
	if ( enabled && !agentIncluded ) {

		agentIncluded = true;
		actions.include( agentJsonFile );

	} else if ( !enabled ) {

		disconnectTokenSockets();
		if ( agentIncluded ) {

			agentIncluded = false;
			actions.exclude( agentJsonFile );

		}

	}

}

actions.on( 'actions updated', syncAgentState );

if ( actions.getSettings().permissions ) io.of( '/xterm' ).on( 'connection', socket => {

	let auth;
	try {

		if ( localOnly && !isLocalClient( socket.handshake.address, socket.request.headers ) ) throw new Error( 'not local' );
		auth = socketAuthorized( socket.request.headers );
		if ( !auth ) throw new Error( 'bad auth' );

	} catch ( e ) { return socket.disconnect(); }

	socket._deskAuth = auth;

	socket.on( 'newTerminal', function( options, cb ) {

		if ( terms[ options.name ] ) return;
		log( "new terminal : " + options.name );
		io.of( '/xterm' + options.name ).on( 'connection', socket => {

			if ( localOnly && !isLocalClient( socket.handshake.address, socket.request.headers ) ) return socket.disconnect();
			const termAuth = socketAuthorized( socket.request.headers );
			if ( !termAuth ) return socket.disconnect();
			socket._deskAuth = termAuth;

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

const listenHost = process.env.DESK_HOST || '127.0.0.1';
server.listen( port, listenHost );
log ( "server running : " + baseURL + "localhost:" + port + homeURL );

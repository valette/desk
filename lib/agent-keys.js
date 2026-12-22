'use strict';

const crypto = require( 'crypto' );
const fs     = require( 'fs-extra' );
const path   = require( 'path' );

let rootDirOverride = null;

function getRootDir () {

	if ( rootDirOverride ) return rootDirOverride;
	return require( 'desk-base' ).getRootDir();

}

function setRootDir ( dir ) {

	rootDirOverride = dir || null;

}

const WRITE_ACTIONS = new Set( [
	'write_string',
	'write_binary',
	'mkdirp',
	'create_directory',
	'add_subdirectory',
	'delete_file',
	'delete_directory',
	'move',
	'copy',
	'set_permissions',
	'unzip_file',
	'compress_to_zip'
] );

const PRESETS = {
	'ui-dev' : {
		actions : [ 'search_files', 'write_string', 'write_binary', 'mkdirp', 'exists', 'ls', 'getRelativePath' ],
		dataDirs : [ 'code', 'data', 'apidata', 'desk-ui-docs', 'agent-ui' ],
		writableDirs : [ 'code', 'data' ],
		manage : false,
		terminal : false,
		readOnly : false
	},
	'read-only' : {
		actions : [ 'search_files', 'exists', 'ls', 'getRelativePath' ],
		dataDirs : [ 'code', 'data', 'apidata', 'desk-ui-docs', 'agent-ui' ],
		writableDirs : [],
		manage : false,
		terminal : false,
		readOnly : true
	},
	'full' : {
		actions : [ '*' ],
		dataDirs : [ '*' ],
		writableDirs : [ '*' ],
		manage : true,
		terminal : true,
		readOnly : false
	}
};

function sha256hex ( value ) {

	return crypto.createHash( 'sha256' ).update( String( value ) ).digest( 'hex' );

}

function storePath () {

	return path.join( getRootDir(), 'agent-keys.json' );

}

function loadStore () {

	const file = storePath();
	if ( !fs.existsSync( file ) ) return { keys : [] };
	try {

		const parsed = JSON.parse( fs.readFileSync( file, 'utf8' ) );
		if ( parsed && Array.isArray( parsed.keys ) ) return parsed;

	} catch ( e ) {}
	return { keys : [] };

}

function saveStore ( store ) {

	const file = storePath();
	fs.writeFileSync( file, JSON.stringify( store, null, 2 ) );
	try { fs.chmodSync( file, '0600' ); } catch ( e ) {}

}

function isExpired ( entry ) {

	return !!( entry && entry.expiry && Date.now() > entry.expiry );

}

function cloneScope ( scope ) {

	return {
		actions : Array.isArray( scope.actions ) ? scope.actions.slice() : [ '*' ],
		dataDirs : Array.isArray( scope.dataDirs ) ? scope.dataDirs.slice() : [ '*' ],
		writableDirs : Array.isArray( scope.writableDirs ) ? scope.writableDirs.slice() : [ '*' ],
		manage : scope.manage !== false,
		terminal : scope.terminal !== false,
		readOnly : !!scope.readOnly
	};

}

function toPublic ( entry ) {

	if ( !entry ) return null;
	const remainingMs = entry.expiry ? entry.expiry - Date.now() : 0;
	const status = entry.expiry && remainingMs <= 0 ? 'expired' : 'active';
	return {
		keyId : entry.id,
		label : entry.label || '',
		preset : entry.preset || null,
		createdAt : entry.createdAt,
		expiresAt : entry.expiry,
		remainingMs,
		lastUsed : entry.lastUsed || null,
		status,
		scope : cloneScope( entry.scope )
	};

}

function normalizeRelPath ( rawPath ) {

	if ( rawPath === undefined || rawPath === null ) return null;
	const s = String( rawPath ).replace( /\\/g, '/' ).trim();
	if ( !s || s.startsWith( '/' ) ) return null;
	const norm = path.posix.normalize( s ).replace( /\/+$/, '' );
	if ( !norm || norm === '.' || norm === '..' || norm.startsWith( '../' ) || norm.startsWith( '/' ) ) return null;
	return norm;

}

function normalizeScopeEntries ( value, fallback ) {

	if ( !Array.isArray( value ) ) return fallback.slice();
	const out = [];
	for ( const v of value ) {

		if ( typeof v !== 'string' ) continue;
		const trimmed = v.trim();
		if ( !trimmed ) continue;
		if ( trimmed === '*' ) {

			out.push( '*' );
			continue;

		}
		const norm = normalizeRelPath( trimmed.replace( /^\/+|\/+$/g, '' ) );
		if ( norm ) out.push( norm );

	}
	return out;

}

function toStringArray ( value, fallback ) {

	if ( !Array.isArray( value ) ) return fallback.slice();
	return value.filter( v => typeof v === 'string' && v.length > 0 );

}

function resolveScope ( preset, customScope ) {

	let base;
	if ( preset !== undefined && preset !== null && preset !== '' ) {

		if ( !Object.prototype.hasOwnProperty.call( PRESETS, preset ) ) {

			throw 'unknown access key preset : ' + preset;

		}
		base = cloneScope( PRESETS[ preset ] );

	} else {

		base = cloneScope( PRESETS.full );

	}

	if ( customScope && typeof customScope === 'object' ) {

		if ( customScope.actions !== undefined ) base.actions = toStringArray( customScope.actions, base.actions );
		if ( customScope.dataDirs !== undefined ) base.dataDirs = normalizeScopeEntries( customScope.dataDirs, base.dataDirs );
		if ( customScope.writableDirs !== undefined ) base.writableDirs = normalizeScopeEntries( customScope.writableDirs, base.writableDirs );
		if ( customScope.manage !== undefined ) base.manage = !!customScope.manage;
		if ( customScope.terminal !== undefined ) base.terminal = !!customScope.terminal;
		if ( customScope.readOnly !== undefined ) base.readOnly = !!customScope.readOnly;

	}

	if ( base.readOnly ) base.writableDirs = [];
	return base;

}

function issueKey ( options = {} ) {

	const { hours = 2, label = '', preset = null, scope } = options;
	const clampedHours = Math.min( 24 * 30, Math.max( 1 / 60, Number( hours ) || 2 ) );
	const resolvedScope = resolveScope( preset, scope );
	const id = 'ak_' + crypto.randomBytes( 6 ).toString( 'hex' );
	const token = crypto.randomBytes( 32 ).toString( 'hex' );
	const hash = sha256hex( token );
	const createdAt = Date.now();
	const expiry = createdAt + clampedHours * 3600 * 1000;

	const entry = {
		id,
		hash,
		label : String( label || '' ),
		preset : preset || null,
		createdAt,
		expiry,
		lastUsed : null,
		scope : resolvedScope
	};

	const store = loadStore();
	store.keys.push( entry );
	saveStore( store );

	return { ...toPublic( entry ), token };

}

function listKeys () {

	return loadStore().keys.map( toPublic );

}

function getKeyById ( keyId ) {

	if ( !keyId ) return null;
	return loadStore().keys.find( k => k.id === keyId ) || null;

}

function revokeKey ( keyId ) {

	const store = loadStore();
	const before = store.keys.length;
	store.keys = store.keys.filter( k => k.id !== keyId );
	if ( store.keys.length === before ) return false;
	saveStore( store );
	return true;

}

function revokeAll () {

	const store = loadStore();
	const count = store.keys.length;
	if ( count > 0 ) {

		store.keys = [];
		saveStore( store );

	}
	return count;

}

function verifyToken ( candidate ) {

	if ( !candidate ) return null;
	const store = loadStore();
	if ( !store.keys.length ) return null;

	const candBuf = Buffer.from( sha256hex( candidate ) );
	let matched = null;

	for ( const entry of store.keys ) {

		const entryBuf = Buffer.from( String( entry.hash || '' ) );
		if ( entryBuf.length === candBuf.length && crypto.timingSafeEqual( candBuf, entryBuf ) ) {

			matched = entry;

		}

	}

	if ( !matched || isExpired( matched ) ) return null;

	const now = Date.now();
	if ( !matched.lastUsed || now - matched.lastUsed > 60000 ) {

		matched.lastUsed = now;
		saveStore( store );

	}

	return {
		kind : 'token',
		keyId : matched.id,
		label : matched.label || '',
		preset : matched.preset || null,
		scope : cloneScope( matched.scope ),
		hash : matched.hash,
		expiry : matched.expiry
	};

}

function isDirAllowed ( allowedList, dirName ) {

	if ( !allowedList ) return true;
	if ( !Array.isArray( allowedList ) ) return false;
	return allowedList.includes( '*' ) || allowedList.includes( dirName );

}

function isPathAllowed ( allowedList, relPath ) {

	if ( !allowedList ) return true;
	if ( !Array.isArray( allowedList ) ) return false;
	if ( allowedList.includes( '*' ) ) return true;
	const norm = normalizeRelPath( relPath );
	if ( !norm ) return false;
	return allowedList.some( entry => norm === entry || norm.startsWith( entry + '/' ) );

}

function isPrefixAncestor ( allowedList, relPath ) {

	if ( !Array.isArray( allowedList ) ) return false;
	const norm = normalizeRelPath( relPath );
	if ( !norm ) return false;
	return allowedList.some( entry => entry !== '*' && entry.startsWith( norm + '/' ) );

}

function extractTopDir ( rawPath ) {

	const norm = normalizeRelPath( rawPath );
	return norm ? norm.split( '/' )[ 0 ] : null;

}

function checkAction ( authContext, POST, actionDef ) {

	if ( !authContext || authContext.kind !== 'token' || !authContext.scope ) return null;

	const scope = authContext.scope;
	const keyId = authContext.keyId;

	if ( POST.manage ) {

		if ( scope.manage === false ) throw `forbidden: key '${keyId}' cannot execute manage actions`;
		return null;

	}

	const name = String( POST.action || '' );
	if ( Array.isArray( scope.actions ) && !scope.actions.includes( '*' ) && !scope.actions.includes( name ) ) {

		throw `forbidden: action '${name}' not allowed for key '${keyId}'`;

	}

	const isWrite = WRITE_ACTIONS.has( name );
	if ( isWrite && scope.readOnly ) {

		throw `forbidden: key '${keyId}' is read-only`;

	}

	function assertDir ( rawPath, writable ) {

		const norm = normalizeRelPath( rawPath );
		if ( !norm ) throw `forbidden: invalid path '${rawPath}' for key '${keyId}'`;
		if ( !isPathAllowed( scope.dataDirs, norm ) ) throw `forbidden: path '${norm}' not allowed for key '${keyId}'`;
		if ( writable && !isPathAllowed( scope.writableDirs, norm ) ) throw `forbidden: path '${norm}' is not writable for key '${keyId}'`;
		return norm;

	}

	if ( name === 'write_string' || name === 'write_binary' ) {

		const outDir = POST.output_directory || POST.outputDirectory || '';
		const fileName = POST.file_name || '';
		if ( String( fileName ).startsWith( '/' ) || String( outDir ).startsWith( '/' ) ) {

			throw `forbidden: invalid path '${outDir || fileName}' for key '${keyId}'`;

		}
		const combined = outDir ? path.posix.join( String( outDir ), String( fileName ) ) : String( fileName );
		const normCombined = assertDir( combined, true );
		if ( outDir ) {

			const normOut = assertDir( outDir, true );
			if ( !( normCombined === normOut || normCombined.startsWith( normOut + '/' ) ) ) {

				throw `forbidden: path '${fileName}' escapes '${outDir}' for key '${keyId}'`;

			}

		}
		return null;

	}

	if ( name === 'mkdirp' || name === 'create_directory' || name === 'delete_directory' || name === 'set_permissions' ) {

		if ( POST.directory !== undefined ) assertDir( POST.directory, true );

	}

	if ( name === 'delete_file' && POST.file_name !== undefined ) {

		assertDir( POST.file_name, true );

	}

	if ( name === 'ls' && POST.directory !== undefined ) {

		assertDir( POST.directory, false );

	}

	if ( ( name === 'exists' || name === 'getRelativePath' ) && POST.path !== undefined ) {

		assertDir( POST.path, false );

	}

	if ( name === 'tail' && POST.file !== undefined ) {

		assertDir( POST.file, false );

	}

	if ( name === 'search_files' ) {

		if ( Array.isArray( POST.roots ) && POST.roots.length > 0 ) {

			for ( const r of POST.roots ) {

				if ( typeof r !== 'string' || !isDirAllowed( scope.dataDirs, r ) ) {

					throw `forbidden: dataDir '${r}' not allowed for key '${keyId}'`;

				}

			}

		} else if ( Array.isArray( scope.dataDirs ) && !scope.dataDirs.includes( '*' ) ) {

			return { roots : [ 'data', 'code' ].filter( r => scope.dataDirs.includes( r ) ) };

		}

	}

	const outDir = POST.output_directory || POST.outputDirectory;
	if ( outDir !== undefined ) {

		assertDir( outDir, isWrite );

	}

	if ( actionDef && Array.isArray( actionDef.parameters ) ) {

		for ( const param of actionDef.parameters ) {

			const val = POST[ param.name ];
			if ( val === undefined ) continue;
			if ( param.type === 'file' || param.type === 'fileString' || param.type === 'directory' ) {

				assertDir( val, false );

			} else if ( param.type === 'fileArray' && Array.isArray( val ) ) {

				for ( const v of val ) assertDir( v, false );

			}

		}

	}

	return null;

}

module.exports = {
	PRESETS,
	WRITE_ACTIONS,
	setRootDir,
	resolveScope,
	issueKey,
	listKeys,
	getKeyById,
	revokeKey,
	revokeAll,
	verifyToken,
	isExpired,
	toPublic,
	isDirAllowed,
	isPathAllowed,
	isPrefixAncestor,
	normalizeRelPath,
	extractTopDir,
	checkAction
};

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

function toPublic ( entry ) {

	if ( !entry ) return null;
	const remainingMs = entry.expiry ? entry.expiry - Date.now() : 0;
	const status = entry.expiry && remainingMs <= 0 ? 'expired' : 'active';
	return {
		keyId : entry.id,
		label : entry.label || '',
		createdAt : entry.createdAt,
		expiresAt : entry.expiry,
		remainingMs,
		lastUsed : entry.lastUsed || null,
		status
	};

}

function issueKey ( options = {} ) {

	const { hours = 2, label = '' } = options;
	const clampedHours = Math.min( 24 * 30, Math.max( 1 / 60, Number( hours ) || 2 ) );
	const id = 'ak_' + crypto.randomBytes( 6 ).toString( 'hex' );
	const token = crypto.randomBytes( 32 ).toString( 'hex' );
	const hash = sha256hex( token );
	const createdAt = Date.now();
	const expiry = createdAt + clampedHours * 3600 * 1000;

	const entry = {
		id,
		hash,
		label : String( label || '' ),
		createdAt,
		expiry,
		lastUsed : null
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
		hash : matched.hash,
		expiry : matched.expiry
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

function extractTopDir ( rawPath ) {

	const norm = normalizeRelPath( rawPath );
	return norm ? norm.split( '/' )[ 0 ] : null;

}

module.exports = {
	setRootDir,
	issueKey,
	listKeys,
	getKeyById,
	revokeKey,
	revokeAll,
	verifyToken,
	isExpired,
	toPublic,
	normalizeRelPath,
	extractTopDir
};

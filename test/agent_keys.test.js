'use strict';

process.env.DESK_SINGLE = '1';

const { test, describe, beforeEach, after } = require( 'node:test' );
const assert = require( 'node:assert' );
const fs = require( 'fs-extra' );
const os = require( 'node:os' );
const path = require( 'node:path' );

const rootDir = fs.mkdtempSync( path.join( os.tmpdir(), 'desk-agent-keys-' ) );
const agentKeys = require( '../lib/agent-keys.js' );
agentKeys.setRootDir( rootDir );

describe( 'agent-keys', () => {

	const storeFile = path.join( rootDir, 'agent-keys.json' );

	beforeEach( () => {

		fs.removeSync( storeFile );

	} );

	after( () => {

		fs.removeSync( rootDir );

	} );

	test( 'lazy store creation, issue/list/verify/revoke/revokeAll, hash-only 0600', () => {

		assert.strictEqual( fs.existsSync( storeFile ), false, 'store not created before first issue' );
		assert.deepStrictEqual( agentKeys.listKeys(), [] );

		const k1 = agentKeys.issueKey( { hours : 1, label : 'k1' } );
		const k2 = agentKeys.issueKey( { hours : 1, label : 'k2' } );
		assert.ok( k1.keyId.startsWith( 'ak_' ) );
		assert.ok( /^[0-9a-f]{64}$/.test( k1.token ) );
		assert.strictEqual( k1.status, 'active' );
		assert.strictEqual( k1.hash, undefined );

		assert.strictEqual( fs.existsSync( storeFile ), true );
		const stat = fs.statSync( storeFile );
		assert.strictEqual( stat.mode & 0o777, 0o600, 'agent-keys.json is chmod 0600' );
		const raw = fs.readFileSync( storeFile, 'utf8' );
		assert.ok( !raw.includes( k1.token ), 'plaintext k1 token not persisted' );
		assert.ok( !raw.includes( k2.token ), 'plaintext k2 token not persisted' );

		const listed = agentKeys.listKeys();
		assert.strictEqual( listed.length, 2 );
		assert.ok( listed.every( e => e.hash === undefined && e.token === undefined ) );

		const v1 = agentKeys.verifyToken( k1.token );
		assert.strictEqual( v1.keyId, k1.keyId );
		assert.strictEqual( v1.label, 'k1' );
		assert.strictEqual( agentKeys.verifyToken( 'deadbeef' ), null );

		assert.strictEqual( agentKeys.revokeKey( k1.keyId ), true );
		assert.strictEqual( agentKeys.revokeKey( k1.keyId ), false );
		assert.strictEqual( agentKeys.verifyToken( k1.token ), null );
		assert.ok( agentKeys.verifyToken( k2.token ), 'k2 remains valid after revoking k1' );

		const removed = agentKeys.revokeAll();
		assert.strictEqual( removed, 1 );
		assert.strictEqual( agentKeys.listKeys().length, 0 );

	} );

	test( 'expired keys are rejected by verifyToken', () => {

		const k = agentKeys.issueKey( { hours : 1, label : 'exp' } );
		const store = JSON.parse( fs.readFileSync( storeFile, 'utf8' ) );
		store.keys[ 0 ].expiry = Date.now() - 1000;
		fs.writeFileSync( storeFile, JSON.stringify( store ) );

		assert.strictEqual( agentKeys.verifyToken( k.token ), null );
		assert.strictEqual( agentKeys.listKeys()[ 0 ].status, 'expired' );

	} );

	test( 'normalizeRelPath and extractTopDir reject absolute and escaping paths', () => {

		assert.strictEqual( agentKeys.normalizeRelPath( 'code/app.js' ), 'code/app.js' );
		assert.strictEqual( agentKeys.normalizeRelPath( 'data/sub/dir/' ), 'data/sub/dir' );
		assert.strictEqual( agentKeys.normalizeRelPath( 'data\\sub\\a.js' ), 'data/sub/a.js' );
		assert.strictEqual( agentKeys.normalizeRelPath( '/etc/passwd' ), null );
		assert.strictEqual( agentKeys.normalizeRelPath( '../secret' ), null );
		assert.strictEqual( agentKeys.normalizeRelPath( 'code/../../secret' ), null );
		assert.strictEqual( agentKeys.normalizeRelPath( '.' ), null );
		assert.strictEqual( agentKeys.normalizeRelPath( '' ), null );

		assert.strictEqual( agentKeys.extractTopDir( 'data/my-app/app.js' ), 'data' );
		assert.strictEqual( agentKeys.extractTopDir( '../secret' ), null );

	} );

} );

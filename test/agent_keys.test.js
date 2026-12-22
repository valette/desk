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

		const k1 = agentKeys.issueKey( { hours : 1, label : 'k1', preset : 'ui-dev' } );
		const k2 = agentKeys.issueKey( { hours : 1, label : 'k2', preset : 'read-only' } );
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
		assert.strictEqual( v1.preset, 'ui-dev' );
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

		const k = agentKeys.issueKey( { hours : 1, label : 'exp', preset : 'ui-dev' } );
		const store = JSON.parse( fs.readFileSync( storeFile, 'utf8' ) );
		store.keys[ 0 ].expiry = Date.now() - 1000;
		fs.writeFileSync( storeFile, JSON.stringify( store ) );

		assert.strictEqual( agentKeys.verifyToken( k.token ), null );
		assert.strictEqual( agentKeys.listKeys()[ 0 ].status, 'expired' );

	} );

	test( 'resolveScope handles presets, custom overrides, readOnly, and unknown presets', () => {

		assert.throws( () => agentKeys.resolveScope( 'nope' ), /unknown access key preset/ );

		const full = agentKeys.resolveScope();
		assert.deepStrictEqual( full.actions, [ '*' ] );
		assert.strictEqual( full.manage, true );
		assert.strictEqual( full.terminal, true );

		const custom = agentKeys.resolveScope( 'ui-dev', { readOnly : true, writableDirs : [ 'code' ] } );
		assert.strictEqual( custom.readOnly, true );
		assert.deepStrictEqual( custom.writableDirs, [], 'readOnly forces writableDirs empty' );

	} );

	test( 'checkAction enforces ui-dev preset rules', () => {

		const k = agentKeys.issueKey( { preset : 'ui-dev', label : 'ui' } );
		const ctx = agentKeys.verifyToken( k.token );

		assert.strictEqual( agentKeys.checkAction( ctx, { action : 'search_files', roots : [ 'apidata', 'code' ] } ), null );
		assert.strictEqual( agentKeys.checkAction( ctx, { action : 'search_files', roots : [ 'data' ] } ), null );
		assert.deepStrictEqual( agentKeys.checkAction( ctx, { action : 'search_files' } ), { roots : [ 'data', 'code' ] } );
		assert.strictEqual( agentKeys.checkAction( ctx, { action : 'write_string', output_directory : 'code', file_name : 'app.js', data : 'x' } ), null );
		assert.strictEqual( agentKeys.checkAction( ctx, { action : 'write_string', output_directory : 'data/sub', file_name : 'x.txt', data : 'x' } ), null );
		assert.strictEqual( agentKeys.checkAction( ctx, { action : 'ls', directory : 'code' } ), null );
		assert.strictEqual( agentKeys.checkAction( ctx, { action : 'exists', path : 'code/app.js' } ), null );

		assert.throws( () => agentKeys.checkAction( ctx, { action : 'pwd' } ), /forbidden/ );
		assert.throws( () => agentKeys.checkAction( ctx, { action : 'sleep', time_in_seconds : 1 } ), /forbidden/ );
		assert.throws( () => agentKeys.checkAction( ctx, { action : 'delete_directory', directory : 'code' } ), /forbidden/ );
		assert.throws( () => agentKeys.checkAction( ctx, { manage : 'list' } ), /forbidden/ );
		assert.throws( () => agentKeys.checkAction( ctx, { manage : 'kill', actionHandle : '1' } ), /forbidden/ );
		assert.throws( () => agentKeys.checkAction( ctx, { action : 'write_string', output_directory : 'apidata', file_name : 'x.js', data : 'x' } ), /not writable/ );
		assert.throws( () => agentKeys.checkAction( ctx, { action : 'write_string', output_directory : 'code', file_name : '../password.json', data : 'x' } ), /forbidden/ );
		assert.throws( () => agentKeys.checkAction( ctx, { action : 'write_string', file_name : '/etc/passwd', data : 'x' } ), /forbidden/ );
		assert.throws( () => agentKeys.checkAction( ctx, { action : 'search_files', roots : [ 'cache' ] } ), /not allowed/ );
		assert.throws( () => agentKeys.checkAction( ctx, { action : 'search_files', roots : [ 'actions' ] } ), /not allowed/ );
		assert.throws( () => agentKeys.checkAction( ctx, { action : 'ls', directory : 'cache' } ), /not allowed/ );

	} );

	test( 'checkAction enforces read-only preset rules', () => {

		const k = agentKeys.issueKey( { preset : 'read-only', label : 'ro' } );
		const ctx = agentKeys.verifyToken( k.token );

		assert.strictEqual( agentKeys.checkAction( ctx, { action : 'search_files', roots : [ 'apidata' ] } ), null );
		assert.strictEqual( agentKeys.checkAction( ctx, { action : 'ls', directory : 'data' } ), null );
		assert.throws( () => agentKeys.checkAction( ctx, { action : 'write_string', output_directory : 'code', file_name : 'x.js', data : 'x' } ), /forbidden/ );
		assert.throws( () => agentKeys.checkAction( ctx, { action : 'mkdirp', directory : 'data/new' } ), /forbidden/ );

	} );

	test( 'checkAction enforces path-prefix scoping', () => {

		const k = agentKeys.issueKey( {
			preset : 'ui-dev',
			label : 'prefix',
			scope : {
				writableDirs : [ 'data/my-app' ],
				dataDirs : [ 'data/my-app', 'apidata', 'desk-ui-docs', 'agent-ui' ]
			}
		} );
		const ctx = agentKeys.verifyToken( k.token );

		// Allowed inside prefix
		assert.strictEqual( agentKeys.checkAction( ctx, { action : 'write_string', output_directory : 'data/my-app', file_name : 'app.js', data : 'ok' } ), null );
		assert.strictEqual( agentKeys.checkAction( ctx, { action : 'write_string', output_directory : 'data/my-app/sub', file_name : 'view.js', data : 'ok' } ), null );
		assert.strictEqual( agentKeys.checkAction( ctx, { action : 'ls', directory : 'data/my-app' } ), null );
		assert.strictEqual( agentKeys.isPrefixAncestor( ctx.scope.dataDirs, 'data' ), true );
		assert.strictEqual( agentKeys.isPrefixAncestor( ctx.scope.dataDirs, 'data/other' ), false );

		// Denied outside prefix or sibling names sharing string prefix
		assert.throws( () => agentKeys.checkAction( ctx, { action : 'write_string', output_directory : 'data', file_name : 'other.js', data : 'no' } ), /forbidden/ );
		assert.throws( () => agentKeys.checkAction( ctx, { action : 'write_string', output_directory : 'data/my-app2', file_name : 'x.js', data : 'no' } ), /forbidden/ );
		assert.throws( () => agentKeys.checkAction( ctx, { action : 'write_string', output_directory : 'data/my-app', file_name : '../other.js', data : 'no' } ), /forbidden/ );
		assert.throws( () => agentKeys.checkAction( ctx, { action : 'search_files', roots : [ 'data' ] } ), /not allowed/ );
		assert.strictEqual( agentKeys.checkAction( ctx, { action : 'search_files', roots : [ 'apidata' ] } ), null );

	} );

} );

'use strict';

const express = require( 'express' );
const fs      = require( 'fs-extra' );
const path    = require( 'path' );

const ALLOWED_GUIDES = new Map( [
	[ 'AGENTS.md', 'AGENTS.md' ],
	[ 'LLM_GUIDE.md', path.join( 'docs', 'LLM_GUIDE.md' ) ]
] );
const CLASS_NAME_RE = /^[A-Za-z0-9_.$]+$/;
const MAX_API_DEPTH = 20;
const MAX_FILE_BYTES = '20mb';

function stripHtml ( html ) {

	if ( !html ) return '';
	return String( html )
		.replace( /<[^>]+>/g, ' ' )
		.replace( /&lt;/g, '<' )
		.replace( /&gt;/g, '>' )
		.replace( /&amp;/g, '&' )
		.replace( /&quot;/g, '"' )
		.replace( /&#39;/g, '\'' )
		.replace( /\s+/g, ' ' )
		.trim();

}

function firstDesc ( jsdoc ) {

	if ( !jsdoc || !Array.isArray( jsdoc[ '@description' ] ) || !jsdoc[ '@description' ].length ) return '';
	return stripHtml( jsdoc[ '@description' ][ 0 ].body );

}

function extractParams ( item ) {

	if ( !item ) return [];
	const docParams = {};
	const rawDocParams = item.jsdoc && Array.isArray( item.jsdoc[ '@param' ] ) ? item.jsdoc[ '@param' ] : [];
	for ( const p of rawDocParams ) {

		if ( p && p.paramName ) {

			docParams[ p.paramName ] = {
				name : p.paramName,
				type : p.type || null,
				description : stripHtml( p.description || '' )
			};

		} else if ( p && p.body ) {

			const m = String( p.body ).match( /^([A-Za-z0-9_$]+)\s*(?:\{([^}]+)\})?\s*([\s\S]*)$/ );
			if ( m ) {

				docParams[ m[ 1 ] ] = {
					name : m[ 1 ],
					type : m[ 2 ] || null,
					description : stripHtml( m[ 3 ] || '' )
				};

			}

		}

	}

	const list = [];
	const seen = new Set();
	if ( Array.isArray( item.params ) ) {

		for ( const p of item.params ) {

			const name = typeof p === 'string' ? p : ( p && p.name );
			if ( !name ) continue;
			seen.add( name );
			const doc = docParams[ name ];
			const entry = {
				name,
				type : doc ? doc.type : null,
				description : doc ? doc.description : ''
			};
			if ( p && typeof p === 'object' && p.defaultValue !== undefined ) entry.defaultValue = p.defaultValue;
			if ( p && typeof p === 'object' && p.optional ) entry.optional = true;
			list.push( entry );

		}

	}
	for ( const [ name, doc ] of Object.entries( docParams ) ) {

		if ( !seen.has( name ) ) list.push( doc );

	}
	return list;

}

function extractReturn ( jsdoc ) {

	if ( !jsdoc || !Array.isArray( jsdoc[ '@return' ] ) || !jsdoc[ '@return' ].length ) return null;
	const r = jsdoc[ '@return' ][ 0 ];
	return {
		type : r.type || null,
		description : stripHtml( r.description || r.body || '' )
	};

}

function wantsMarkdown ( req ) {

	if ( req.query && req.query.format === 'md' ) return true;
	const accept = req.headers.accept || '';
	return /text\/markdown/i.test( accept ) && !/application\/json/i.test( accept );

}

function decodeRelPath ( rawPath ) {

	let s = String( rawPath || '' );
	try { s = decodeURIComponent( s ); } catch ( e ) {}
	return s.replace( /^\/+/, '' );

}

function httpError ( status, message ) {

	const err = new Error( message );
	err.status = status;
	return err;

}

function createAgentRouter ( options ) {

	const { actions, agentKeys, homeURL, socketPath, deskDir, deskUiDir } = options;
	const apidataDir = path.join( deskUiDir, 'compiled/dist/resource/apidata' );
	const apiIndexPath = path.join( apidataDir, 'apiviewer.json' );
	const router = express.Router();

	let apiIndexCache = null;
	let apiIndexMtime = 0;

	async function loadApiIndex () {

		const stat = await fs.stat( apiIndexPath );
		if ( apiIndexCache && stat.mtimeMs === apiIndexMtime ) return apiIndexCache;
		const parsed = await fs.readJson( apiIndexPath );
		apiIndexCache = parsed.apiindex || null;
		apiIndexMtime = stat.mtimeMs;
		return apiIndexCache;

	}

	async function searchApi ( query, limit = 30 ) {

		const q = String( query || '' ).trim().toLowerCase();
		const cap = Math.min( 200, Math.max( 1, parseInt( limit, 10 ) || 30 ) );
		const idx = await loadApiIndex();
		if ( !idx ) return { query, total : 0, matches : [] };

		const fullNames = idx.fullNames || [];
		const types = idx.types || [];
		const index = idx.index || {};
		const scored = [];

		for ( const [ key, refs ] of Object.entries( index ) ) {

			const cleanKey = key.startsWith( '#' ) ? key.slice( 1 ) : key;
			const lower = cleanKey.toLowerCase();
			if ( !lower.includes( q ) ) continue;

			const isMember = key.startsWith( '#' );
			for ( const ref of refs ) {

				const typeName = types[ ref[ 0 ] ] || '';
				const className = fullNames[ ref[ 1 ] ] || ( isMember ? '' : cleanKey );
				if ( typeName === 'method_priv' || typeName === 'method_intl' || typeName === 'doctree' || typeName === 'package' ) continue;

				const isDesk = className.startsWith( 'desk.' );
				let score = 0;
				if ( lower === q ) score += 100;
				else if ( lower.startsWith( q ) ) score += 40;
				if ( !isMember ) score += 30;
				if ( isDesk ) score += 25;
				if ( typeName === 'class' ) score += 20;
				if ( typeName === 'method_pub' || typeName === 'property_pub' || typeName === 'event' ) score += 10;

				scored.push( {
					score,
					className,
					member : isMember ? cleanKey : null,
					kind : typeName
				} );

			}

		}

		scored.sort( ( a, b ) => {

			if ( b.score !== a.score ) return b.score - a.score;
			if ( a.className !== b.className ) return a.className.localeCompare( b.className );
			return String( a.member || '' ).localeCompare( String( b.member || '' ) );

		} );

		const seen = new Set();
		const unique = [];
		for ( const item of scored ) {

			const k = `${item.className}|${item.member || ''}|${item.kind}`;
			if ( seen.has( k ) ) continue;
			seen.add( k );
			unique.push( {
				className : item.className,
				member : item.member,
				kind : item.kind
			} );

		}

		return {
			query,
			total : unique.length,
			matches : unique.slice( 0, cap )
		};

	}

	async function loadRawClass ( className ) {

		if ( !CLASS_NAME_RE.test( className ) || className.includes( '..' ) ) return null;
		const rel = className.replace( /\./g, '/' ) + '.json';
		const abs = path.join( apidataDir, rel );
		if ( !abs.startsWith( apidataDir + path.sep ) ) return null;
		if ( !( await fs.pathExists( abs ) ) ) return null;
		return await fs.readJson( abs );

	}

	function extractCompactMembers ( cls, { includePrivate = false, origin = null } = {} ) {

		const properties = {};
		const events = {};
		const statics = {};
		const members = {};

		for ( const [ name, p ] of Object.entries( cls.properties || {} ) ) {

			if ( !includePrivate && ( name.startsWith( '_' ) || p.access === 'private' ) ) continue;
			const entry = {};
			if ( p.check || p.type ) entry.type = p.check || p.type;
			if ( p.init !== undefined ) entry.init = p.init;
			if ( p.nullable !== undefined ) entry.nullable = p.nullable;
			if ( p.event ) entry.event = p.event;
			const desc = firstDesc( p.jsdoc );
			if ( desc ) entry.description = desc;
			if ( origin ) entry.definedIn = origin;
			properties[ name ] = entry;

		}

		for ( const [ name, e ] of Object.entries( cls.events || {} ) ) {

			const entry = {};
			if ( e.type ) entry.type = e.type;
			const desc = firstDesc( e.jsdoc );
			if ( desc ) entry.description = desc;
			if ( origin ) entry.definedIn = origin;
			events[ name ] = entry;

		}

		for ( const [ name, s ] of Object.entries( cls.statics || {} ) ) {

			if ( !includePrivate && ( s.access === 'private' || s.access === 'protected' || name.startsWith( '_' ) ) ) continue;
			const entry = {};
			if ( s.type ) entry.type = s.type;
			if ( s.type === 'function' ) {

				const params = extractParams( s );
				if ( params.length ) entry.params = params;
				const ret = extractReturn( s.jsdoc );
				if ( ret ) entry.returns = ret;

			}
			const desc = firstDesc( s.jsdoc );
			if ( desc ) entry.description = desc;
			if ( origin ) entry.definedIn = origin;
			statics[ name ] = entry;

		}

		for ( const [ name, m ] of Object.entries( cls.members || {} ) ) {

			if ( m.type !== 'function' ) continue;
			if ( !includePrivate && m.access !== 'public' ) continue;
			const entry = {};
			const params = extractParams( m );
			if ( params.length ) entry.params = params;
			const ret = extractReturn( m.jsdoc );
			if ( ret ) entry.returns = ret;
			const desc = firstDesc( m.jsdoc );
			if ( desc ) entry.description = desc;
			if ( origin ) entry.definedIn = origin;
			members[ name ] = entry;

		}

		return { properties, events, statics, members };

	}

	async function getClassDoc ( className, { inherited = false, includePrivate = false } = {} ) {

		const root = await loadRawClass( className );
		if ( !root ) return null;

		const own = extractCompactMembers( root, { includePrivate } );
		const doc = {
			className : root.className || className,
			type : root.type || 'class',
			superClass : root.superClass || null,
			mixins : Array.isArray( root.mixins ) ? root.mixins.slice() : [],
			description : firstDesc( root.jsdoc ),
			construct : root.construct ? {
				description : firstDesc( root.construct.jsdoc ),
				params : extractParams( root.construct )
			} : null,
			properties : own.properties,
			events : own.events,
			statics : own.statics,
			members : own.members
		};

		if ( inherited ) {

			const visited = new Set( [ doc.className ] );
			const queue = [];
			for ( const mx of doc.mixins ) queue.push( { name : mx, depth : 1 } );
			if ( doc.superClass ) queue.push( { name : doc.superClass, depth : 1 } );
			doc.ancestors = [];

			while ( queue.length ) {

				const { name, depth } = queue.shift();
				if ( !name || visited.has( name ) || depth > MAX_API_DEPTH ) continue;
				visited.add( name );

				const anc = await loadRawClass( name );
				if ( !anc ) continue;
				doc.ancestors.push( name );

				const extracted = extractCompactMembers( anc, { includePrivate, origin : name } );
				for ( const bucket of [ 'properties', 'events', 'statics', 'members' ] ) {

					for ( const [ k, v ] of Object.entries( extracted[ bucket ] ) ) {

						if ( !Object.prototype.hasOwnProperty.call( doc[ bucket ], k ) ) {

							doc[ bucket ][ k ] = v;

						}

					}

				}

				if ( Array.isArray( anc.mixins ) ) {

					for ( const mx of anc.mixins ) queue.push( { name : mx, depth : depth + 1 } );

				}
				if ( anc.superClass ) queue.push( { name : anc.superClass, depth : depth + 1 } );

			}

		}

		return doc;

	}

	function fmtParams ( params ) {

		if ( !Array.isArray( params ) || !params.length ) return '';
		return params.map( p => p.type ? `${p.name}: ${p.type}` : p.name ).join( ', ' );

	}

	function renderClassMarkdown ( doc ) {

		const lines = [ `# ${doc.className} (${doc.type})`, '' ];
		if ( doc.superClass ) lines.push( `- **superClass**: \`${doc.superClass}\`` );
		if ( doc.mixins && doc.mixins.length ) lines.push( `- **mixins**: ${doc.mixins.map( m => '`' + m + '`' ).join( ', ' )}` );
		if ( doc.ancestors && doc.ancestors.length ) lines.push( `- **ancestors**: ${doc.ancestors.map( a => '`' + a + '`' ).join( ', ' )}` );
		if ( doc.description ) lines.push( '', doc.description );

		if ( doc.construct ) {

			lines.push( '', '## Constructor', `\`new ${doc.className}(${fmtParams( doc.construct.params )})\`` );
			if ( doc.construct.description ) lines.push( doc.construct.description );

		}

		const propKeys = Object.keys( doc.properties || {} );
		if ( propKeys.length ) {

			lines.push( '', '## Properties' );
			for ( const k of propKeys ) {

				const p = doc.properties[ k ];
				const meta = [ p.type, p.init !== undefined ? `init=${JSON.stringify( p.init )}` : null, p.definedIn ? `from ${p.definedIn}` : null ].filter( Boolean ).join( ', ' );
				lines.push( `- \`${k}\`${meta ? ` (${meta})` : ''}${p.description ? ` — ${p.description}` : ''}` );

			}

		}

		const evtKeys = Object.keys( doc.events || {} );
		if ( evtKeys.length ) {

			lines.push( '', '## Events' );
			for ( const k of evtKeys ) {

				const e = doc.events[ k ];
				const meta = [ e.type, e.definedIn ? `from ${e.definedIn}` : null ].filter( Boolean ).join( ', ' );
				lines.push( `- \`${k}\`${meta ? ` (${meta})` : ''}${e.description ? ` — ${e.description}` : ''}` );

			}

		}

		const staticKeys = Object.keys( doc.statics || {} );
		if ( staticKeys.length ) {

			lines.push( '', '## Statics' );
			for ( const k of staticKeys ) {

				const s = doc.statics[ k ];
				const sig = s.type === 'function' ? `${k}(${fmtParams( s.params )})` : k;
				const ret = s.returns && s.returns.type ? ` → ${s.returns.type}` : '';
				const from = s.definedIn ? ` *(from ${s.definedIn})*` : '';
				lines.push( `- \`${sig}${ret}\`${from}${s.description ? ` — ${s.description}` : ''}` );

			}

		}

		const memberKeys = Object.keys( doc.members || {} );
		if ( memberKeys.length ) {

			lines.push( '', '## Methods' );
			for ( const k of memberKeys ) {

				const m = doc.members[ k ];
				const ret = m.returns && m.returns.type ? ` → ${m.returns.type}` : '';
				const from = m.definedIn ? ` *(from ${m.definedIn})*` : '';
				lines.push( `- \`${k}(${fmtParams( m.params )})${ret}\`${from}${m.description ? ` — ${m.description}` : ''}` );

			}

		}

		return lines.join( '\n' ) + '\n';

	}

	function renderApiSearchMarkdown ( res ) {

		const lines = [ `# API search: \`${res.query}\` (${res.total} total)`, '' ];
		for ( const m of res.matches ) {

			const label = m.member ? `${m.className}#${m.member}` : m.className;
			lines.push( `- \`${label}\` (${m.kind})` );

		}
		return lines.join( '\n' ) + '\n';

	}

	async function resolveDataDirPath ( rawRel ) {

		const cleaned = decodeRelPath( rawRel );
		const norm = agentKeys.normalizeRelPath( cleaned );
		if ( !norm ) throw httpError( 400, `invalid path: ${rawRel}` );
		const parts = norm.split( '/' );
		const topDir = parts[ 0 ];

		const dataDirs = ( actions.getSettings() || {} ).dataDirs || {};
		const srcObj = dataDirs[ topDir ];
		if ( !srcObj ) throw httpError( 404, `unknown dataDir: ${topDir}` );

		const src = typeof srcObj === 'object' ? srcObj.path : srcObj;
		const rootPath = src.startsWith( '/' ) ? src : actions.fullPath( src );
		let rootReal;
		try { rootReal = await fs.realpath( rootPath ); }
		catch ( e ) { throw httpError( 404, `dataDir not found on disk: ${topDir}` ); }

		const subRel = parts.slice( 1 ).join( '/' );
		const targetAbs = subRel ? path.join( rootReal, subRel ) : rootReal;
		if ( !( targetAbs === rootReal || targetAbs.startsWith( rootReal + path.sep ) ) ) {

			throw httpError( 403, `path escapes dataDir '${topDir}'` );

		}

		// Prevent symlink escapes by verifying realpath of the target (or nearest existing ancestor for PUT).
		let checkPath = targetAbs;
		while ( checkPath !== rootReal && !( await fs.pathExists( checkPath ) ) ) {

			const parent = path.dirname( checkPath );
			if ( parent === checkPath ) break;
			checkPath = parent;

		}
		if ( await fs.pathExists( checkPath ) ) {

			const realCheck = await fs.realpath( checkPath );
			if ( !( realCheck === rootReal || realCheck.startsWith( rootReal + path.sep ) ) ) {

				throw httpError( 403, `symlink escapes dataDir '${topDir}'` );

			}

		}

		return {
			topDir,
			subRel,
			normRel : subRel ? `${topDir}/${subRel}` : topDir,
			rootReal,
			targetAbs
		};

	}

	function gitBranchOf ( abs ) {

		// best-effort current branch of a working tree ; works for a plain
		// .git directory or for a gitdir: "path" file (submodule / worktree)
		try {

			const gitRef = path.join( abs, '.git' );
			const stat = fs.statSync( gitRef );
			if ( !stat.isFile() && !stat.isDirectory() ) return null;

			let gitDir = gitRef;
			if ( stat.isFile() ) {

				const m = fs.readFileSync( gitRef, 'utf8' ).trim().match( /^gitdir:\s*(.+)$/ );
				if ( !m ) return null;
				gitDir = path.resolve( abs, m[ 1 ].trim() );

			}
			const head = fs.readFileSync( path.join( gitDir, 'HEAD' ), 'utf8' ).trim();
			const m = head.match( /^ref:\s*refs\/heads\/(.+)$/ );
			return m ? m[ 1 ] : ( head || null );

		}
		catch ( e ) {

			return null;

		}

	}

	function isGitCheckout ( abs ) {

		try { return fs.pathExistsSync( path.join( abs, '.git' ) ); }
		catch ( e ) { return false; }

	}

	function buildDevInfo () {

		// real on-disk path each dataDir resolves to (following symlinks) and
		// whether that target is a git checkout — the mapping an agent working
		// directly on the server files needs but that the UI-only context shouldn't show
		const settings = actions.getSettings() || {};

		let uiReal = deskUiDir;
		try { uiReal = fs.realpathSync( deskUiDir ); }
		catch ( e ) {}

		const dataDirs = Object.keys( settings.dataDirs || {} )
			.map( ( dir ) => {

				let real = path.join( deskDir, dir );
				try { real = fs.realpathSync( real ); }
				catch ( e ) {}

				return {
					name : dir,
					path : real,
					git : isGitCheckout( real )
				};

			} );

		// The desk-ui bundle the browser actually loads is compiled/dist ;
		// editing desk-ui source only takes effect after a rebuild + redeploy.
		const deployDir = path.join( uiReal, 'compiled', 'dist' );

		// We do NOT decide here whether desk-ui is developable: the same facts
		// can look different once symlinks resolve (node_modules/desk-ui can be
		// a local git checkout or a downloaded npm module). We expose the raw
		// markers and both cases below, and leave it to the agent to determine
		// which case applies — and to warn the user when an edit or rebuild
		// attempt hits a non-developable install.
		return {
			rootDir : deskDir,
			deskUI : {
				link : deskUiDir,
				path : uiReal,
				git : {
					branch : gitBranchOf( uiReal ),
					checkout : isGitCheckout( uiReal )
				},
				source : fs.pathExistsSync( path.join( uiReal, 'source' ) ),
				compileConfig : fs.pathExistsSync( path.join( uiReal, 'compile.json' ) ),
				servedFrom : deployDir
			},
			dataDirs,
			libraryDevNotes : [
				`desk-ui resolves from ${deskUiDir} to ${uiReal}. Determine which of the two cases below applies from the deskUI fields (git.checkout / source / compileConfig) — do NOT assume a symlink to a checkout.`,
				`CASE A — git source checkout (deskUI.git.checkout AND deskUI.source AND deskUI.compileConfig are all true): library edits are possible. Edit ${uiReal}/source/..., then rebuild & redeploy so the running server serves it: "cd ${uiReal} && npm run compile && npm run deploy" (qx-rs), then hard-reload the browser. The browser loads the compiled bundle at ${deployDir}/desk-ui/index.js — a source-only edit is NOT served until compile+deploy run.`,
				`CASE B — downloaded npm module (any of the three markers above missing, e.g. a plain package in node_modules with only compiled/dist): desk-ui CANNOT be edited or rebuilt from this server. If the task requires a library change, warn the user about this limitation early instead of trying and failing. Customization is still possible via the runtime ?script= loop only: PUT scripts under code/ and open ?script=code/app.js — they are NOT compiled by qx-rs, so no rebuild is needed. To enable real library work, install desk-ui as a git checkout instead of the package (e.g. mv node_modules/desk-ui /tmp/desk-ui-pkg && git clone git@github.com:valette/desk-ui.git node_modules/desk-ui), then reload this page.`,
				`If you attempted an edit/rebuild and it failed because case B applies (missing source/ or compile.json, read-only module), tell the user precisely why, and what the read-only limitation means for their request.`,
				`To write a file via HTTP (not just browse): PUT ${homeURL}agent/files/<dataDir>/<path> with "Content-Type: application/octet-stream" — the /files router uses express.raw, and without that header an express.urlencoded parser turns the body into an object that is saved verbatim ("[object Object]").`,
				`Isolated test server: DESK_ROOTDIR=$(mktemp -d) DESK_SINGLE=1 PORT=8080 node desk.js (never touches the real ~/desk).`
			]
		};

	}

	function buildAgentInfo ( auth, isDev ) {

		const settings = actions.getSettings() || {};
		const dataDirs = Object.keys( settings.dataDirs || {} );
		const sampleDir = 'code';
		const sampleScript = `${sampleDir}/app.js`;
		let pkg = {};
		try { pkg = fs.readJsonSync( path.join( deskUiDir, 'package.json' ) ); }
		catch ( e ) {}
		const devDeps = pkg.devDependencies || {};
		const deps = pkg.dependencies || {};
		const versions = {
			'desk-ui' : pkg.version || null,
			'@qooxdoo/framework' : devDeps[ '@qooxdoo/framework' ] || deps[ '@qooxdoo/framework' ] || null,
			'three' : devDeps.three || deps.three || null,
			'qx-rs' : devDeps[ 'qx-rs' ] || deps[ 'qx-rs' ] || null
		};

		const starterScript = [
			`// Save via PUT <origin>${homeURL}agent/files/${sampleScript}`,
			`// Open at <origin>${homeURL}?script=${sampleScript}&token=<key>`,
			`// Runs inside (function (__dirname) { ... })("${sampleDir}/") — wrap await in (async () => { ... })().`,
			'(async () => {',
			'\tconst win = new qx.ui.window.Window( "My UI" );',
			'\twin.setLayout( new qx.ui.layout.VBox( 8 ) );',
			'\twin.set( { width : 480, height : 320 } );',
			'\twin.add( new qx.ui.basic.Label( "Hello from desk-ui (" + __dirname + ")" ) );',
			'\twin.open();',
			'\twin.center();',
			'})();'
		].join( '\n' );

		const runtimeScriptNotes = [
			`?script=<dataDir>/<path>.js works from any readable dataDir (e.g. ${sampleScript}); code/ is only a default convention.`,
			`To preview in a browser, append &token=<key> (e.g. <origin>${homeURL}?script=${sampleScript}&token=<key>). It sets/replaces the deskAuth cookie and 302-strips ?token= — no Basic auth or manual cookie clearing needed.`,
			'Always check GET /agent/api?q=<term> and GET /agent/api/<ClassName>?inherited=1 before guessing Qooxdoo or desk.* names (e.g. qx.ui.splitpane.Pane, container.removeAllMeshes(true)).',
			'The script runs inside a non-async IIFE: (function (__dirname) { ... })("<dir>/").',
			'No top-level await — wrap async code in (async () => { ... })().',
			'desk.Actions is already initialized before ?script= executes (no desk.Actions.initAsync() needed).',
			'Only append &noauto=1 if code/init.js exists and overrides ?script=.',
			'desk-web readURL already cache-busts fetches (and .js files served from deskDir set Cache-Control: no-cache).',
			'Runtime scripts are NOT compiled by qx-rs, so standard ES2020+ JS works natively; use qx.Class.define(...) only when subclassing Qooxdoo classes/widgets.',
			'Injected globals available: THREE, _, async, chroma, d3, bb, jstat, numeric, randomJS, MHD.'
		];

		const info = {
			homeURL,
			socketPath,
			versions,
			dataDirs,
			endpoints : {
				apiSearch : `${homeURL}agent/api?q=<term>&limit=30`,
				apiClass : `${homeURL}agent/api/<ClassName>?inherited=1`,
				ls : `${homeURL}agent/ls/<dataDir>`,
				files : `${homeURL}agent/files/<dataDir>/<path>`,
				search : `${homeURL}agent/search?q=<term>&roots=code,data`,
				guides : [
					`${homeURL}agent/guide/AGENTS.md`,
					`${homeURL}agent/guide/LLM_GUIDE.md`
				],
				apiDocs : [
					`${homeURL}desk-ui-docs/API.md`,
					`${homeURL}desk-ui-docs/ARCHITECTURE.md`
				],
				apiViewer : `${homeURL}apiviewer/`
			},
			docs : {
				guides : [
					`${homeURL}agent/guide/AGENTS.md`,
					`${homeURL}agent/guide/LLM_GUIDE.md`
				],
				apiDocs : [
					`${homeURL}desk-ui-docs/API.md`,
					`${homeURL}desk-ui-docs/ARCHITECTURE.md`
				],
				apiData : `${homeURL}apidata/`,
				apiViewer : `${homeURL}apiviewer/`
			},
			runtimeScriptNotes,
			workflow : [
				`Search APIs via HTTP before guessing class/method names: GET <origin>${homeURL}agent/api?q=<term>.`,
				`Read compact class docs: GET <origin>${homeURL}agent/api/<ClassName>?inherited=1 (add &format=md for Markdown).`,
				`List files: GET <origin>${homeURL}agent/ls/<dataDir> or grep text via GET <origin>${homeURL}agent/search?q=<term>&roots=code,data.`,
				`Write UI script via HTTP: PUT <origin>${homeURL}agent/files/${sampleScript} with "Authorization: Bearer <key>" and body "Content-Type: application/octet-stream" (the /files router is express.raw; a form-urlencoded/JSON body is saved verbatim).`,
				`Load & inspect in browser at <origin>${homeURL}?script=${sampleScript}&token=<key> (sets/replaces the deskAuth cookie via 302; no Basic auth or desk.Actions.initAsync() needed).`
			],
			starterScript
		};

		if ( auth && auth.kind === 'token' ) {

			info.key = {
				keyId : auth.keyId,
				label : auth.label || ''
			};

		}

		if ( isDev ) {

			info.dev = buildDevInfo();

		} else {

			// point library developers at the deployment/dev context
			info.devContext = `${homeURL}agent?context=dev`;

		}

		return info;

	}

	function renderAgentMarkdown ( info ) {

		return [
			'# desk-ui Remote Agent Guide',
			'',
			`- **homeURL**: \`${info.homeURL}\``,
			`- **socketPath**: \`${info.socketPath}\``,
			`- **dataDirs**: ${info.dataDirs.map( d => '`' + d + '`' ).join( ', ' )}`,
			`- **versions**: desk-ui \`${info.versions[ 'desk-ui' ]}\`, @qooxdoo/framework \`${info.versions[ '@qooxdoo/framework' ]}\`, three \`${info.versions.three}\`, qx-rs \`${info.versions[ 'qx-rs' ]}\``,
			info.key ? `- **key**: \`${info.key.keyId}\`${info.key.label ? ' (' + info.key.label + ')' : ''}` : null,
			info.devContext ? `- **Building desk-ui itself?** Get the library-development/deployment context with \`GET ${info.devContext}\`.` : null,
			'',
			'## HTTP Endpoints (no Socket.IO required)',
			`- Search API: \`GET ${info.endpoints.apiSearch}\``,
			`- Class doc: \`GET ${info.endpoints.apiClass}\` (add \`&format=md\`)`,
			`- List dir: \`GET ${info.endpoints.ls}\``,
			`- Read/write file: \`GET/PUT ${info.endpoints.files}\` (\`PUT\` requires \`Authorization: Bearer\` or \`X-Desk-Agent\`)`,
			`- Text search: \`GET ${info.endpoints.search}\``,
			'',
			'## Runtime `?script=` Notes',
			...info.runtimeScriptNotes.map( s => `- ${s}` ),
			'',
			'## Docs & API Data',
			...info.endpoints.guides.map( u => `- Guide: ${u}` ),
			...info.endpoints.apiDocs.map( u => `- Doc: ${u}` ),
			`- API Viewer: \`${info.endpoints.apiViewer}\``,
			'',
			'## UI Authoring Loop (no server work)',
			...info.workflow.map( ( s, i ) => `${i + 1}. ${s}` ),
			'',
			'## Starter Script',
			'```js',
			info.starterScript,
			'```',
			info.dev ? '## Library Development / Deployment (context=dev)' : null,
			info.dev ? `- **rootDir**: \`${info.dev.rootDir}\`` : null,
			info.dev ? `- **desk-ui**: \`${info.dev.deskUI.link}\` -> \`${info.dev.deskUI.path}\`` : null,
			info.dev ? `- **desk-ui install facts** (agent decides the case): git checkout \`${info.dev.deskUI.git.checkout}\`, source/ \`${info.dev.deskUI.source}\`, compile.json \`${info.dev.deskUI.compileConfig}\`` : null,
			info.dev ? `- **served bundle**: \`${info.dev.deskUI.servedFrom}\`` : null,
			info.dev ? '- **dataDirs** (real path): ' + info.dev.dataDirs.map( d => '\`' + d.name + '\` -> \`' + d.path + '\`' ).join( ', ' ) : null,
			info.dev ? '**Library / deployment notes (both cases):**' : null,
			...( info.dev ? info.dev.libraryDevNotes.map( s => `  - ${s}` ) : [] ),
			''
		].filter( l => l !== null ).join( '\n' );

	}

	router.get( '/', ( req, res ) => {

		const isDev = req.query.context === 'dev';
		const info = buildAgentInfo( req._deskAuth, isDev );
		if ( wantsMarkdown( req ) ) {

			res.setHeader( 'Content-Type', 'text/markdown; charset=utf-8' );
			return res.send( renderAgentMarkdown( info ) );

		}
		res.json( info );

	} );

	router.get( '/guide/:name', ( req, res ) => {

		const name = req.params.name;
		const relPath = ALLOWED_GUIDES.get( name );
		if ( !relPath ) return res.sendStatus( 404 );
		const filePath = path.join( deskUiDir, relPath );
		if ( !fs.existsSync( filePath ) ) return res.sendStatus( 404 );
		res.setHeader( 'Content-Type', 'text/markdown; charset=utf-8' );
		res.sendFile( filePath );

	} );

	router.get( '/api', async ( req, res ) => {

		try {

			const q = req.query.q;
			if ( typeof q !== 'string' || !q.trim() ) {

				return res.status( 400 ).json( { error : 'query parameter "q" is required' } );

			}
			const result = await searchApi( q, req.query.limit );
			if ( wantsMarkdown( req ) ) {

				res.setHeader( 'Content-Type', 'text/markdown; charset=utf-8' );
				return res.send( renderApiSearchMarkdown( result ) );

			}
			res.json( result );

		} catch ( e ) {

			res.status( e.status || 500 ).json( { error : String( e.message || e ) } );

		}

	} );

	router.get( '/api/:className', async ( req, res ) => {

		try {

			const inherited = req.query.inherited === '1' || req.query.inherited === 'true';
			const includePrivate = req.query.includePrivate === '1' || req.query.includePrivate === 'true';
			const doc = await getClassDoc( req.params.className, { inherited, includePrivate } );
			if ( !doc ) return res.status( 404 ).json( { error : 'class not found: ' + req.params.className } );
			if ( wantsMarkdown( req ) ) {

				res.setHeader( 'Content-Type', 'text/markdown; charset=utf-8' );
				return res.send( renderClassMarkdown( doc ) );

			}
			res.json( doc );

		} catch ( e ) {

			res.status( e.status || 500 ).json( { error : String( e.message || e ) } );

		}

	} );

	router.use( '/ls', async ( req, res ) => {

		if ( req.method !== 'GET' ) return res.sendStatus( 405 );
		try {

			const rel = decodeRelPath( req.path );
			if ( !rel ) {

				const dirs = Object.keys( ( actions.getSettings() || {} ).dataDirs || {} );
				return res.json( { dirs } );

			}

			const resolved = await resolveDataDirPath( rel );
			const stat = await fs.stat( resolved.targetAbs );
			if ( !stat.isDirectory() ) return res.status( 400 ).json( { error : 'not a directory: ' + resolved.normRel } );

			const names = await fs.readdir( resolved.targetAbs );
			const entries = await Promise.all( names.map( async name => {

				try {

					const st = await fs.stat( path.join( resolved.targetAbs, name ) );
					return { name, isDirectory : st.isDirectory(), size : st.size, mtime : st.mtimeMs };

				} catch ( e ) {

					return { name, isDirectory : false, size : 0, mtime : 0 };

				}

			} ) );
			res.json( { path : resolved.normRel, entries } );

		} catch ( e ) {

			const status = e.status || ( e.code === 'ENOENT' ? 404 : 500 );
			res.status( status ).json( { error : String( e.message || e ) } );

		}

	} );

	router.use( '/files', express.raw( { type : '*/*', limit : MAX_FILE_BYTES } ), async ( req, res ) => {

		try {

			const rel = decodeRelPath( req.path );
			if ( req.method === 'GET' ) {

				const resolved = await resolveDataDirPath( rel );
				const stat = await fs.stat( resolved.targetAbs );
				if ( stat.isDirectory() ) return res.status( 400 ).json( { error : 'path is a directory: ' + resolved.normRel } );
				res.setHeader( 'Cache-Control', 'no-cache' );
				return res.sendFile( resolved.targetAbs );

			}

			if ( req.method === 'PUT' ) {

				// CSRF guard: cookie-only requests must include an explicit Authorization or X-Desk-Agent header.
				if ( req._deskAuthMethod === 'cookie' && !req.headers.authorization && !req.headers[ 'x-desk-agent' ] ) {

					return res.status( 403 ).json( { error : 'PUT requires Authorization header or X-Desk-Agent header' } );

				}
				const resolved = await resolveDataDirPath( rel );
				if ( !resolved.subRel ) return res.status( 400 ).json( { error : 'cannot overwrite a dataDir root' } );
				await fs.mkdirs( path.dirname( resolved.targetAbs ) );
				const buf = Buffer.isBuffer( req.body ) ? req.body : Buffer.from( String( req.body || '' ) );
				await fs.writeFile( resolved.targetAbs, buf );
				return res.json( { ok : true, path : resolved.normRel, bytes : buf.length } );

			}

			return res.sendStatus( 405 );

		} catch ( e ) {

			const status = e.status || ( e.code === 'ENOENT' ? 404 : 500 );
			res.status( status ).json( { error : String( e.message || e ) } );

		}

	} );

	router.get( '/search', async ( req, res ) => {

		try {

			const q = req.query.q;
			if ( typeof q !== 'string' || !q.length ) {

				return res.status( 400 ).json( { error : 'query parameter "q" is required' } );

			}
			const params = {
				action : 'search_files',
				query : q,
				stdout : true,
				silent : true
			};
			if ( typeof req.query.roots === 'string' && req.query.roots.trim() ) {

				params.roots = req.query.roots.split( ',' ).map( s => s.trim() ).filter( Boolean );

			}
			if ( typeof req.query.glob === 'string' ) params.glob = req.query.glob;
			if ( req.query.regex !== undefined ) params.regex = req.query.regex;
			if ( req.query.case_sensitive !== undefined ) params.case_sensitive = req.query.case_sensitive;
			if ( req.query.context !== undefined ) params.context = req.query.context;
			if ( req.query.max !== undefined ) params.max = req.query.max;

			const result = await actions.execute( params );
			if ( result && result.error ) {

				return res.status( 400 ).json( { error : String( result.error.message || result.error ) } );

			}
			res.json( result ? result.stdout : null );

		} catch ( e ) {

			res.status( e.status || 500 ).json( { error : String( e.message || e ) } );

		}

	} );

	return router;

}

module.exports = { createAgentRouter };

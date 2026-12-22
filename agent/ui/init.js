(function () {

	if ( typeof qx === 'undefined' || typeof desk === 'undefined' ) return;

	const socket = desk.Actions.getInstance().getSocket();
	const settingsBtn = desk.Actions.getSettingsButton();
	if ( !socket || !settingsBtn || !settingsBtn.getMenu() ) return;
	if ( typeof window === 'undefined' || window.__deskAgentUiInstalled ) return;
	window.__deskAgentUiInstalled = true;

	let win = null;

	function formatRemaining ( ms ) {

		if ( ms === undefined || ms === null ) return '';
		if ( ms <= 0 ) return 'expired';
		const totalMin = Math.ceil( ms / 60000 );
		const h = Math.floor( totalMin / 60 );
		const m = totalMin % 60;
		if ( h > 0 ) return h + 'h ' + m + 'm';
		return m + 'm';

	}

	function copyText ( text, field, button, originalLabel ) {

		const done = () => {

			button.setLabel( 'Copied!' );
			setTimeout( () => button.setLabel( originalLabel ), 1500 );

		};

		if ( navigator.clipboard && typeof navigator.clipboard.writeText === 'function' ) {

			navigator.clipboard.writeText( text ).then( done, () => {

				field.focus();
				field.selectAllText();
				try { document.execCommand( 'copy' ); } catch ( e ) {}
				done();

			} );

		} else {

			field.focus();
			field.selectAllText();
			try { document.execCommand( 'copy' ); } catch ( e ) {}
			done();

		}

	}

	function emitAccessKey ( payload ) {

		return new Promise( ( resolve, reject ) => {

			socket.emit( 'accessKey', payload, res => {

				if ( res && res.error ) reject( new Error( res.error ) );
				else resolve( res );

			} );

		} );

	}

	function openManager () {

		if ( win && !win.isDisposed() ) {

			win.open();
			win.setActive( true );
			refreshList();
			return;

		}

		win = new qx.ui.window.Window( 'Agent Access Keys' );
		win.setLayout( new qx.ui.layout.VBox( 8 ) );
		win.set( { width : 560, height : 540, contentPadding : 10, allowClose : true, allowMinimize : false } );

		// Issue new key form
		const formGroup = new qx.ui.groupbox.GroupBox( 'Issue New Key' );
		formGroup.setLayout( new qx.ui.layout.Grid( 8, 6 ) );
		formGroup.getLayout().setColumnFlex( 1, 1 );

		const labelField = new qx.ui.form.TextField();
		labelField.setPlaceholder( 'e.g. ui-agent' );
		formGroup.add( new qx.ui.basic.Label( 'Label' ), { row : 0, column : 0 } );
		formGroup.add( labelField, { row : 0, column : 1 } );

		const hoursField = new qx.ui.form.TextField( '4' );
		formGroup.add( new qx.ui.basic.Label( 'Duration (hours)' ), { row : 1, column : 0 } );
		formGroup.add( hoursField, { row : 1, column : 1 } );

		const issueBtn = new qx.ui.form.Button( 'Issue Key' );
		formGroup.add( issueBtn, { row : 2, column : 1 } );

		win.add( formGroup );

		// One-time issued key panel
		const issuedGroup = new qx.ui.groupbox.GroupBox( 'New Key (shown once)' );
		issuedGroup.setLayout( new qx.ui.layout.VBox( 6 ) );
		issuedGroup.setVisibility( 'excluded' );

		issuedGroup.add( new qx.ui.basic.Label( 'Agent URL' ) );
		const urlRow = new qx.ui.container.Composite( new qx.ui.layout.HBox( 6 ) );
		const urlField = new qx.ui.form.TextField();
		urlField.setReadOnly( true );
		const copyUrlBtn = new qx.ui.form.Button( 'Copy URL' );
		copyUrlBtn.setToolTipText( 'Copy the one-time agent onboarding URL (with embedded access token) to the clipboard.' );
		urlRow.add( urlField, { flex : 1 } );
		urlRow.add( copyUrlBtn );
		issuedGroup.add( urlRow );

		issuedGroup.add( new qx.ui.basic.Label( 'Agent Prompt' ) );
		const promptField = new qx.ui.form.TextArea();
		promptField.set( { readOnly : true, height : 56, wrap : true } );
		issuedGroup.add( promptField );

		const copyRow = new qx.ui.container.Composite( new qx.ui.layout.HBox( 6 ) );
		const copyPromptBtn = new qx.ui.form.Button( 'Copy Prompt' );
		copyPromptBtn.setToolTipText( 'Copy the ready-to-paste prompt above (including the agent URL and token) to give to a coding agent.' );
		copyRow.add( copyPromptBtn );
		issuedGroup.add( copyRow );

		win.add( issuedGroup );

		let lastFullUrl = '';
		let lastPrompt = '';
		copyUrlBtn.addListener( 'execute', () => {

			if ( lastFullUrl ) copyText( lastFullUrl, urlField, copyUrlBtn, 'Copy URL' );

		} );
		copyPromptBtn.addListener( 'execute', () => {

			if ( lastPrompt ) copyText( lastPrompt, promptField, copyPromptBtn, 'Copy Prompt' );

		} );

		// Active keys list
		const listHeader = new qx.ui.container.Composite( new qx.ui.layout.HBox( 6 ) );
		listHeader.add( new qx.ui.basic.Label( '<b>Active Keys</b>' ).set( { rich : true } ), { flex : 1 } );
		const refreshBtn = new qx.ui.form.Button( 'Refresh' );
		listHeader.add( refreshBtn );
		win.add( listHeader );

		const scroll = new qx.ui.container.Scroll();
		const listContainer = new qx.ui.container.Composite( new qx.ui.layout.VBox( 4 ) );
		scroll.add( listContainer );
		win.add( scroll, { flex : 1 } );

		const statusLabel = new qx.ui.basic.Label( '' );
		statusLabel.setRich( true );
		win.add( statusLabel );

		async function doRefresh () {

			try {

				const res = await emitAccessKey( { list : true } );
				listContainer.removeAll();
				const keys = ( res && res.keys ) || [];
				if ( !keys.length ) {

					listContainer.add( new qx.ui.basic.Label( 'No agent keys.' ) );
					return;

				}

				keys.forEach( key => {

					const row = new qx.ui.container.Composite( new qx.ui.layout.HBox( 8 ).set( { alignY : 'middle' } ) );
					row.set( { padding : 4 } );
					const info = ( key.label || key.keyId ) +
						'  (' + ( key.status === 'expired' ? 'expired' : formatRemaining( key.remainingMs ) ) + ')';
					row.add( new qx.ui.basic.Label( info ), { flex : 1 } );
					const revokeBtn = new qx.ui.form.Button( 'Revoke' );
					revokeBtn.addListener( 'execute', async () => {

						try {

							await emitAccessKey( { revoke : true, keyId : key.keyId } );
							statusLabel.setValue( 'Revoked ' + key.keyId );
							doRefresh();

						} catch ( e ) {

							statusLabel.setValue( 'Error: ' + e.message );

						}

					} );
					row.add( revokeBtn );
					listContainer.add( row );

				} );

			} catch ( e ) {

				statusLabel.setValue( 'Error: ' + e.message );

			}

		}

		win.__refreshAgentKeys = doRefresh;

		refreshBtn.addListener( 'execute', doRefresh );

		issueBtn.addListener( 'execute', async () => {

			try {

				const hours = Number( hoursField.getValue() ) || 4;
				const label = ( labelField.getValue() || '' ).trim();
				const res = await emitAccessKey( { issue : hours, label, multi : true } );
				lastFullUrl = window.location.origin + res.agentURL;
				lastPrompt = 'Connect to ' + lastFullUrl +
					' (read it first for endpoints and conventions) and build a desk-ui interface.';
				urlField.setValue( lastFullUrl );
				promptField.setValue( lastPrompt );
				issuedGroup.setVisibility( 'visible' );
				statusLabel.setValue( 'Issued ' + res.keyId );
				doRefresh();

			} catch ( e ) {

				statusLabel.setValue( 'Error: ' + e.message );

			}

		} );

		win.open();
		win.center();
		doRefresh();

	}

	function refreshList () {

		if ( win && win.__refreshAgentKeys ) win.__refreshAgentKeys();

	}

	function getLogoutURL () {

		const match = ( document.cookie || '' ).match( /(?:^|;\s*)homeURL=([^;]*)/ );
		const base = match ? decodeURIComponent( match[ 1 ] ) : '/';
		return base.replace( /\/+$/, '' ) + '/logout';

	}

	function openLogoutPrompt () {

		const promptWin = new qx.ui.window.Window( 'Agent token session' ).set( {
			layout : new qx.ui.layout.VBox( 10 ),
			width : 400,
			modal : true,
			showMinimize : false,
			showMaximize : false,
			contentPadding : 14
		} );

		promptWin.add( new qx.ui.basic.Label(
			'This browser session is currently authenticated with an agent access token. ' +
			'Managing agent access keys requires a password-authenticated user session.'
		).set( { rich : true, wrap : true } ) );

		const buttons = new qx.ui.container.Composite( new qx.ui.layout.HBox( 8 ).set( { alignX : 'right' } ) );
		const cancelBtn = new qx.ui.form.Button( 'Cancel' );
		cancelBtn.addListener( 'execute', () => promptWin.close() );
		const logoutBtn = new qx.ui.form.Button( 'Log out and sign in as user' );
		logoutBtn.addListener( 'execute', () => {

			window.location.href = getLogoutURL();

		} );
		buttons.add( cancelBtn );
		buttons.add( logoutBtn );
		promptWin.add( buttons );

		promptWin.addListener( 'close', () => promptWin.destroy() );
		promptWin.open();
		promptWin.center();

	}

	function onMenuClick () {

		socket.emit( 'accessKey', { list : true }, res => {

			if ( !res || res.error ) {

				openLogoutPrompt();
				return;

			}
			openManager();

		} );

	}

	function installMenu () {

		const menu = settingsBtn.getMenu();
		if ( menu.getChildren().some( c => c.getLabel && c.getLabel() === 'Agent access keys...' ) ) return;
		const btn = new qx.ui.menu.Button( 'Agent access keys...' );
		btn.addListener( 'execute', onMenuClick );
		menu.add( btn );

	}

	// Always show the menu entry; clicking checks whether this is an owner or token session.
	installMenu();

})();

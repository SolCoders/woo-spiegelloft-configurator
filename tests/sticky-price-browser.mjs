/** Verify the real shortcode's sticky price with Chromium's DevTools protocol. */
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const [ wpLoad, browserPath ] = process.argv.slice( 2 );
if ( ! wpLoad || ! browserPath ) {
	throw new Error( 'Usage: node tests/sticky-price-browser.mjs /path/to/wp-load.php /path/to/chrome' );
}
const helper = join( dirname( fileURLToPath( import.meta.url ) ), 'storefront-feedback-fixture.php' );
const php = ( mode, input ) => {
	const result = spawnSync( process.env.WCS_TEST_PHP || 'php', [ helper, wpLoad, mode ], { input: input ? JSON.stringify( input ) : '', encoding: 'utf8', windowsHide: true } );
	if ( result.status !== 0 ) { throw new Error( result.stderr || result.error?.message || 'Fixture helper failed' ); }
	return JSON.parse( result.stdout );
};
const pause = ( ms ) => new Promise( ( resolve ) => setTimeout( resolve, ms ) );
let fixture;
let browser;
let socket;
let directory;
let checks = 0;
const check = ( valid, label ) => {
	if ( ! valid ) { throw new Error( 'FAIL: ' + label ); }
	console.log( 'PASS: ' + label );
	checks++;
};
try {
	fixture = php( 'setup' );
	fixture.imports = [];
	if ( fixture.config_error ) { throw new Error( 'Fixture configuration: ' + fixture.config_error ); }
	directory = await mkdtemp( join( tmpdir(), 'wcs-layout-browser-' ) );
	browser = spawn( browserPath, [ '--headless=new', '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', '--user-data-dir=' + join( directory, 'profile' ), 'about:blank' ], { windowsHide: true, stdio: 'ignore' } );
	let port;
	for ( let i = 0; i < 100; i++ ) {
		try { port = ( await readFile( join( directory, 'profile', 'DevToolsActivePort' ), 'utf8' ) ).split( '\n' )[0]; break; } catch { await pause( 100 ); }
	}
	if ( ! port ) { throw new Error( 'Browser did not start' ); }
	const targets = await ( await fetch( 'http://127.0.0.1:' + port + '/json/list' ) ).json();
	socket = new WebSocket( targets.find( ( target ) => target.type === 'page' ).webSocketDebuggerUrl );
	await new Promise( ( resolve, reject ) => { socket.addEventListener( 'open', resolve, { once: true } ); socket.addEventListener( 'error', reject, { once: true } ); } );
	let sequence = 0;
	const pending = new Map();
	const exceptions = [];
	socket.addEventListener( 'message', ( event ) => {
		const message = JSON.parse( event.data );
		if ( message.method === 'Page.javascriptDialogOpening' ) {
			socket.send( JSON.stringify( { id: ++sequence, method: 'Page.handleJavaScriptDialog', params: { accept: true } } ) );
		}
		if ( message.method === 'Runtime.exceptionThrown' ) { exceptions.push( message.params.exceptionDetails.text ); }
		const request = pending.get( message.id );
		if ( request ) { pending.delete( message.id ); message.error ? request.reject( new Error( message.error.message ) ) : request.resolve( message.result ); }
	} );
	const send = ( method, params = {} ) => new Promise( ( resolve, reject ) => {
		const id = ++sequence;
		pending.set( id, { resolve, reject } );
		socket.send( JSON.stringify( { id, method, params } ) );
	} );
	const evaluate = async ( expression ) => {
		const result = await send( 'Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true } );
		if ( result.exceptionDetails ) { throw new Error( result.exceptionDetails.exception?.description || result.exceptionDetails.text ); }
		return result.result.value;
	};
	const waitFor = async ( expression ) => {
		for ( let i = 0; i < 450; i++ ) {
			try { const value = await evaluate( expression ); if ( value ) { return value; } }
			catch ( error ) { if ( ! /context|navigat/i.test( error.message ) ) { throw error; } }
			await pause( 100 );
		}
		const diagnostic = await evaluate( '({path:location.pathname,ready:document.readyState,forms:document.querySelectorAll(".wcs-configurator").length,text:document.body.innerText.slice(0,500)})' );
		throw new Error( 'Timed out waiting for page state: ' + JSON.stringify( diagnostic ) );
	};
	const navigate = async ( url ) => {
		await send( 'Page.navigate', { url } );
		await waitFor( 'document.readyState === "complete" && location.href === ' + JSON.stringify( url ) );
	};
	await send( 'Page.enable' );
	await send( 'Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false } );
	await send( 'Runtime.enable' );
	await send( 'Network.enable' );
	await send( 'Page.bringToFront' );
	await send( 'Emulation.setFocusEmulationEnabled', { enabled: true } );

 await navigate(fixture.base);
 await evaluate('document.body.innerHTML='+JSON.stringify('<div style="height:250px"></div><main style="max-width:620px;margin:auto">'+fixture.html+'</main><div style="height:900px"></div>'));
 await evaluate('window.testCurrencySymbol=document.querySelector(".woocommerce-Price-currencySymbol").textContent');
 await evaluate('(async()=>{const base='+JSON.stringify(fixture.base)+';const link=document.createElement("link");link.rel="stylesheet";link.href=base+"wp-content/plugins/woo-spiegelloft-configurator/assets/css/storefront.css?sticky="+Date.now();document.head.append(link);await new Promise(r=>link.onload=r);for(const src of ["wp-includes/js/jquery/jquery.min.js","wp-content/plugins/woo-spiegelloft-configurator/assets/js/storefront-rules.js","wp-content/plugins/woo-spiegelloft-configurator/assets/js/pricing.js","wp-content/plugins/woo-spiegelloft-configurator/assets/js/storefront.js"]){await new Promise((resolve,reject)=>{const s=document.createElement("script");s.src=base+src+"?sticky="+Date.now();s.onload=resolve;s.onerror=reject;document.head.append(s)})}})()');
 await waitFor('!!window.jQuery && jQuery(".wcs-configurator").data("current-total")!==undefined');
 await evaluate('document.body.style.margin="0";jQuery(".wcs-configurator__content").append("<div style=height:1400px></div>");window.header=document.querySelector(".wcs-configurator__header--sticky-price");void 0');
 check(await evaluate('header.getBoundingClientRect().height<=66 && parseFloat(getComputedStyle(header.querySelector(".wcs-configurator__price")).fontSize)<=30'),'Price header stays compact');
 await evaluate('jQuery(".wcs-configurator__content").css({maxHeight:300,overflowY:"auto"});void 0');
 await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:1,y:1});
 check(await evaluate('getComputedStyle(document.querySelector(".wcs-configurator__content")).scrollbarColor==="rgba(0, 0, 0, 0) rgba(0, 0, 0, 0)"'),'Scrollbar is hidden outside the options body');
 const headerPoint=await evaluate('(()=>{const r=header.getBoundingClientRect();return {x:r.left+20,y:r.top+10}})()');
 await send('Input.dispatchMouseEvent',{type:'mouseMoved',...headerPoint});
 check(await evaluate('getComputedStyle(document.querySelector(".wcs-configurator__content")).scrollbarColor==="rgba(0, 0, 0, 0) rgba(0, 0, 0, 0)"'),'Hovering the price header leaves the scrollbar hidden');
 const contentPoint=await evaluate('(()=>{const r=document.querySelector(".wcs-configurator__content").getBoundingClientRect();window.fieldWidthBeforeHover=document.querySelector(".wcs-dimension-input").getBoundingClientRect().width;return {x:r.left+10,y:r.top+10}})()');
 await send('Input.dispatchMouseEvent',{type:'mouseMoved',...contentPoint});
 check(await evaluate('getComputedStyle(document.querySelector(".wcs-configurator__content")).scrollbarColor.includes("rgb(10, 135, 140)")'),'Scrollbar appears when hovering the options body');
 check(await evaluate('Math.abs(document.querySelector(".wcs-dimension-input").getBoundingClientRect().width-fieldWidthBeforeHover)<1'),'Scrollbar visibility does not shift the fields');
 await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:1,y:1});
 check(await evaluate('getComputedStyle(document.querySelector(".wcs-configurator__content")).scrollbarColor==="rgba(0, 0, 0, 0) rgba(0, 0, 0, 0)"'),'Scrollbar hides again when leaving the options body');
 await evaluate('jQuery(".wcs-configurator__content").css({maxHeight:"",overflowY:""});void 0');
 for(const width of [320,375,768,1280]){
  await send('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false});
  await evaluate('scrollTo(0,0)');await pause(100);
  check(await evaluate('jQuery(header).find(".wcs-configurator__price").is(":visible")'),'Price header is visible at '+width+'px');
  await evaluate('scrollTo(0,header.getBoundingClientRect().top+scrollY+300)');
  await waitFor('Math.abs(header.getBoundingClientRect().top)<2');
  check(await evaluate('(()=>{const r=header.getBoundingClientRect(),p=header.querySelector(".wcs-configurator__price").getBoundingClientRect();return getComputedStyle(header).position==="fixed"&&r.top>=-1&&p.top>=0&&p.bottom<innerHeight&&p.left>=0&&p.right<=innerWidth&&header.contains(document.elementFromPoint(p.left+p.width/2,p.top+p.height/2))})()'),'Price is fixed above scrolling options at '+width+'px');
  check(await evaluate('getComputedStyle(header).backgroundColor===getComputedStyle(document.querySelector(".wcs-configurator__panel")).backgroundColor'),'Fixed header blends with the configurator at '+width+'px');
 }
 await evaluate('window.beforePrice=jQuery(".wcs-configurator").data("current-total");jQuery(".wcs-dimension-input").first().val(600).trigger("change");void 0');
 await waitFor('!jQuery(".wcs-configurator__price").hasClass("is-counting")');
 check(await evaluate('jQuery(".wcs-configurator").data("current-total")!==beforePrice && jQuery(".wcs-configurator__price").text()===jQuery(".wcs-configurator__footer-price").text() && jQuery(".wcs-configurator__price").text().includes(testCurrencySymbol)'),'Sticky and footer prices update together and retain the currency after changing a dimension');
 await evaluate('jQuery("body").append("<div class=site-header style=position:fixed;top:0;left:0;width:100%;height:56px;background:white;z-index:100></div>");dispatchEvent(new Event("resize"));void 0');
 await waitFor('Math.abs(header.getBoundingClientRect().top-56)<2');
 check(true,'Sticky price clears the fixed site header');
 await evaluate('jQuery("body").append("<div id=wpadminbar style=position:fixed;top:0;left:0;width:100%;height:32px;background:white;z-index:101></div>");jQuery(".site-header").css("top",32);dispatchEvent(new Event("resize"));void 0');
 await waitFor('Math.abs(header.getBoundingClientRect().top-88)<2');
 check(true,'Sticky price clears stacked WordPress and site headers');
 await evaluate('jQuery("#wpadminbar,.site-header").remove();scrollTo(0,0);jQuery("main").wrap("<div id=scroll-shell style=height:500px;overflow:auto;position:relative></div>");scrollTo(0,document.querySelector("#scroll-shell").getBoundingClientRect().top+scrollY-80);document.querySelector("#scroll-shell").scrollTop=300;void 0');
 await waitFor('getComputedStyle(header).position==="fixed" && Math.abs(header.getBoundingClientRect().top-document.querySelector("#scroll-shell").getBoundingClientRect().top)<2');
 check(true,'Header remains fixed inside an outer scrolling container');
 await evaluate('document.querySelector("#scroll-shell").scrollTop=650;void 0');
 await waitFor('Math.abs(header.getBoundingClientRect().top-document.querySelector("#scroll-shell").getBoundingClientRect().top)<2');
 check(true,'Further container scrolling leaves the header in place');
 await evaluate('jQuery("main").unwrap();dispatchEvent(new Event("resize"));void 0');
 await evaluate('jQuery("#wpadminbar,.site-header").remove();dispatchEvent(new Event("resize"));scrollTo(0,document.querySelector(".wcs-configurator__panel").getBoundingClientRect().bottom+scrollY+100);void 0');
 await pause(100);
 check(await evaluate('header.getBoundingClientRect().bottom<=1'),'Price header stops sticking after the configurator ends');
 check(exceptions.length===0,'No uncaught browser exceptions');
 console.log('Completed '+checks+' sticky-price browser checks.');
} finally {
	if ( fixture ) { php( 'cleanup', fixture ); }
	if ( socket ) { socket.close(); }
	if ( browser ) { browser.kill(); }
	if ( directory ) {
		const profile = join( directory, 'profile' );
		if ( dirname( profile ) !== directory || !directory.startsWith( tmpdir() ) ) { throw new Error( 'Unexpected temporary browser path' ); }
		await pause( 500 );
		await rm( profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 } );
	}
}

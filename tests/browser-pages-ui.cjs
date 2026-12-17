// The Browser button counts TerminAI Browser's pages (also while it runs hidden) and, with more than one, lists them:
// a click brings one to the front, × closes it. Against a fake browser on a test port, never the real one.
// After `npx electron-vite build`: CODEX_HOME=<scratch> TERMINAI_TEST_BUILD=1 npx electron tests/browser-pages-ui.cjs
const {app}=require('electron'),fs=require('fs'),os=require('os'),path=require('path'),http=require('http'),assert=require('assert/strict');
if(!process.env.CODEX_HOME){console.error('Set CODEX_HOME to a scratch folder.');process.exit(1)}
const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'terminai-browser-pages-')));app.setPath('userData',dir);
fs.writeFileSync(path.join(dir,'prefs.json'),JSON.stringify({seenWelcome:true,voice:{enabled:false},tabs:[]}));
let pages=[{id:'AAAA1111',type:'page',title:'Inbox (3) - Gmail',url:'https://mail.google.com/mail/u/0/'},{id:'BBBB2222',type:'page',title:'Lofi beats video',url:'https://www.youtube.com/watch?v=x'},{id:'CCCC3333',type:'page',title:'Idealista',url:'https://www.idealista.com/'},{id:'EXT00000',type:'background_page',title:'ext',url:'chrome-extension://abc/bg.html'}];
const hits=[];
const fake=http.createServer((req,res)=>{hits.push(req.url);const j=o=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(o))};
  if(req.url==='/json/version')return j({Browser:'Chrome/159.0.8154.0'});
  if(req.url==='/json/list')return j(pages);
  const m=req.url.match(/^\/json\/(activate|close)\/(\w+)$/);if(m){if(m[1]==='close')pages=pages.filter(p=>p.id!==m[2]);return res.end('ok')}
  res.statusCode=404;res.end()});
fake.listen(0,'127.0.0.1',()=>{process.env.TERMINAI_TEST_BROWSER_PORT=String(fake.address().port);require(path.join(__dirname,'../out/main/index.js'))});
const delay=ms=>new Promise(r=>setTimeout(r,ms));
app.on('browser-window-created',(_e,win)=>win.webContents.once('did-finish-load',()=>{void(async()=>{
  const js=code=>win.webContents.executeJavaScript(code);
  for(let i=0;i<60&&!await js(`!!document.querySelector('.tb-browser .nc-count')`);i++)await delay(200);
  assert.equal(await js(`document.querySelector('.tb-browser .nc-count').textContent`),'3','three pages counted (not the extension)');
  await js(`document.querySelector('.tb-browser-btn').click()`);await delay(300);
  assert.deepEqual(await js(`[...document.querySelectorAll('.tb-page strong')].map(e=>e.textContent)`),['Inbox (3) - Gmail','Lofi beats video','Idealista']);
  fs.writeFileSync(path.join(os.tmpdir(),'terminai-browser-pages.png'),(await win.webContents.capturePage(undefined,{stayHidden:true})).toPNG());
  await js(`document.querySelectorAll('.tb-page-x')[2].click()`);await delay(400);
  assert.ok(hits.includes('/json/close/CCCC3333'),'× closes that page');
  assert.equal(await js(`document.querySelectorAll('.tb-page').length`),2);
  await js(`document.querySelectorAll('.tb-page > button')[2].click()`);await delay(400);
  assert.ok(hits.includes('/json/activate/BBBB2222'),'a click brings the video page to the front');
  assert.ok(await js(`!document.querySelector('.tb-pages')`),'the list closes');
  console.log('PASS browser pages: counted on the button, listed, shown and closed');
  fake.close();fs.rmSync(dir,{recursive:true,force:true});app.quit();
})().catch(e=>{console.error(e);fake.close();fs.rmSync(dir,{recursive:true,force:true});app.exit(1)})}));
setTimeout(()=>{console.error('browser pages UI timeout');app.exit(1)},40000).unref();

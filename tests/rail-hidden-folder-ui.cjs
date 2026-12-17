// Grouped by folder, a folder whose chats are all hidden is hidden too; the footer's "N hidden" shows them all again.
// After `npx electron-vite build`: CODEX_HOME=<scratch> TERMINAI_TEST_BUILD=1 npx electron tests/rail-hidden-folder-ui.cjs
const {app}=require('electron'),fs=require('fs'),os=require('os'),path=require('path'),assert=require('assert/strict');
if(!process.env.CODEX_HOME){console.error('Set CODEX_HOME to a scratch folder.');process.exit(1)}
const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'terminai-rail-hidden-')));app.setPath('userData',dir);
const [a,b,c]=['alpha','beta','gamma'].map(n=>{const p=path.join(dir,n);fs.mkdirSync(p);return p});
const tab=(cwd,title,hidden=false)=>({cwd,title,customTitle:title,notes:'',focusedMs:0,hidden});
fs.writeFileSync(path.join(dir,'prefs.json'),JSON.stringify({seenWelcome:true,groupByFolder:true,voice:{enabled:false},railWidth:300,tabs:[tab(a,'a-one'),tab(a,'a-two',true),tab(b,'b-one',true),tab(c,'c-one',true),tab(c,'c-two',true)]}));
const delay=ms=>new Promise(r=>setTimeout(r,ms));
app.on('browser-window-created',(_e,win)=>win.webContents.once('did-finish-load',()=>{void(async()=>{
  const js=code=>win.webContents.executeJavaScript(code);
  const heads=()=>js(`[...document.querySelectorAll('.rail-group-name')].map(e=>e.textContent.split('/').pop())`);
  const rows=()=>js(`[...document.querySelectorAll('.rail .tab-title')].map(e=>e.textContent)`);
  for(let i=0;i<60&&(await rows()).length<1;i++)await delay(150);
  await delay(800);
  assert.deepEqual(await heads(),['alpha'],'beta and gamma (all hidden) are not shown');
  assert.deepEqual(await rows(),['a-one']);
  assert.equal(await js(`document.querySelector('.rail-hidden-footer button')?.textContent`),'4 hidden');
  fs.writeFileSync(path.join(os.tmpdir(),'terminai-rail-hidden-1.png'),(await win.webContents.capturePage(undefined,{stayHidden:true})).toPNG());
  await js(`document.querySelector('.rail-hidden-footer button').click()`);await delay(300);
  assert.deepEqual(await heads(),['alpha','beta','gamma'],'all folders back');
  assert.deepEqual(await rows(),['a-one','a-two','b-one','c-one','c-two']);
  await js(`document.querySelector('.rail-hidden-footer button').click()`);await delay(300);
  assert.deepEqual(await heads(),['alpha']);
  console.log('PASS rail: all-hidden folders hide; the footer shows them again');
  fs.rmSync(dir,{recursive:true,force:true});app.quit();
})().catch(e=>{console.error(e);fs.rmSync(dir,{recursive:true,force:true});app.exit(1)})}));
setTimeout(()=>{console.error('rail hidden UI timeout');app.exit(1)},40000).unref();
require(path.join(__dirname,'../out/main/index.js'));

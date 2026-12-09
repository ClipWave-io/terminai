// Grouped by folder, a chat dragged onto another folder's chat (or its heading) takes its whole folder there,
// instead of snapping back. After `npx electron-vite build`: CODEX_HOME=<scratch> TERMINAI_TEST_BUILD=1 npx electron tests/rail-row-moves-folder-ui.cjs
const {app}=require('electron'),fs=require('fs'),os=require('os'),path=require('path'),assert=require('assert/strict');
if(!process.env.CODEX_HOME){console.error('Set CODEX_HOME to a scratch folder.');process.exit(1)}
const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'terminai-rail-move-')));app.setPath('userData',dir);
const [a,b,c]=['alpha','beta','gamma'].map(n=>{const p=path.join(dir,n);fs.mkdirSync(p);return p});
const tab=(cwd,title)=>({cwd,title,customTitle:title,notes:'',focusedMs:0});
fs.writeFileSync(path.join(dir,'prefs.json'),JSON.stringify({seenWelcome:true,groupByFolder:true,voice:{enabled:false},railWidth:300,tabs:[tab(a,'a-one'),tab(a,'a-two'),tab(b,'b-one'),tab(c,'c-deck')]}));
const delay=ms=>new Promise(r=>setTimeout(r,ms));
app.on('browser-window-created',(_e,win)=>win.webContents.once('did-finish-load',()=>{void(async()=>{
  const js=code=>win.webContents.executeJavaScript(code);
  const rows=()=>js(`Array.from(document.querySelectorAll('.rail .tab-title')).map(e=>e.textContent)`);
  for(let i=0;i<60&&(await rows()).length<4;i++)await delay(150);
  assert.deepEqual(await rows(),['a-one','a-two','b-one','c-deck']);
  const drag=(from,toSel)=>js(`(()=>{const dt=new DataTransfer(),src=[...document.querySelectorAll('.rail .tab')].find(t=>t.querySelector('.tab-title').textContent==='${from}'),dst=${toSel};
    src.dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:dt}));dst.dispatchEvent(new DragEvent('dragover',{bubbles:true,cancelable:true,dataTransfer:dt}));
    const lit=!!document.querySelector('.rail-group.dropping');dst.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt}));src.dispatchEvent(new DragEvent('dragend',{bubbles:true,dataTransfer:dt}));return lit})()`);
  // The lone chat of gamma dropped on a chat of alpha: gamma goes above alpha.
  await drag('c-deck',`[...document.querySelectorAll('.rail .tab')].find(t=>t.querySelector('.tab-title').textContent==='a-two')`);
  await delay(300);
  assert.deepEqual(await rows(),['c-deck','a-one','a-two','b-one']);
  // Dropped on a folder heading: beta goes above gamma.
  await drag('b-one',`[...document.querySelectorAll('.rail-group')].find(g=>g.textContent.includes('gamma')).querySelector('.rail-group-head')`);
  await delay(300);
  assert.deepEqual(await rows(),['b-one','c-deck','a-one','a-two']);
  // Inside its own folder a chat still moves alone.
  await drag('a-two',`[...document.querySelectorAll('.rail .tab')].find(t=>t.querySelector('.tab-title').textContent==='a-one')`);
  await delay(300);
  assert.deepEqual(await rows(),['b-one','c-deck','a-two','a-one']);
  await delay(1500);assert.equal(await js(`document.querySelectorAll('.rail-group').length`),3);
  fs.writeFileSync(path.join(os.tmpdir(),'terminai-rail-move.png'),(await win.webContents.capturePage(undefined,{stayHidden:true})).toPNG());
  console.log('PASS rail: a chat dropped on another folder moves its folder; within its folder it moves alone');
  fs.rmSync(dir,{recursive:true,force:true});app.quit();
})().catch(e=>{console.error(e);fs.rmSync(dir,{recursive:true,force:true});app.exit(1)})}));
setTimeout(()=>{console.error('rail move UI timeout');app.exit(1)},40000).unref();
require(path.join(__dirname,'../out/main/index.js'));

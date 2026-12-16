#!/usr/bin/env node
// Dependency-free client for TerminAI's local tab control channel (src/main/control.ts).
//   terminai list
//   terminai open --cwd <dir> [--name <n>] [--group <g>] [--foreground] [--cols N --rows N] [--command '<shell line>' | -- <argv...>]
//   terminai send <id> <text...> [--no-enter]
//   terminai read <id> [--lines N]
//   terminai close <id>
//   terminai focus <id>
//   terminai show <file>                                   the file in the Files pane beside the tabs (PDF, image, text)
//   terminai todo [--shared|--personal] [--open] [--mine]   read-only, straight from the files
//   terminai todo map                                      every page: shared columns, private lists with what each is for, open tasks
//   terminai todo start|done|reopen <task id or title>     through the app, which commits it; start links the task to this tab
//   terminai todo add <title> --to <page> [--note <text>] [--tags seo,onboarding]  page: matteo, together, ilai, unassigned or a private list's name
//   terminai todo tag <id or title> +seo -onboarding      add (+seo or seo) or remove (-seo) topics; =seo,ads sets them all, = clears them
//   terminai todo request <title> [--note <text>] [--urgent]  a request to the partner: a task in their column, they accept or decline it
//   terminai todo accept|decline <id or title> [--note <message>]  answer a request made to you
//   terminai todo about <list> <text>                      what a private list is for (empty text clears it)
//   terminai log [YYYY-MM-DD]                              the work log of a day (yours and the partner's): conversations, hours, finished work
//   terminai team list                                     every shared session of the workspace (the partner's too): id, owner, title, folder, status, live
//   terminai team read <id> [--lines N]                    its recent turns
//   terminai team send <id> <message>                      to that session's agent, typed in there when it is free; prints the message id
//   terminai team send --to <person> <message>             to a person: their requests session for you takes it (one request at a time)
//   terminai team reply <message id> <answer>              answer a message that reached this tab
//   terminai team replies <message id>                     answers to a message you sent
//   terminai update [--restart]  check for a new TerminAI now (it downloads and asks to restart); --restart installs a downloaded one now
//   terminai ask-grok <question> [--bot <name>] [--agent <name>]  ask one of your bots (Settings › Connections); the answer arrives in this tab later
//   terminai log hook                                      Claude Code's UserPromptSubmit hook: hands finished work of other tabs to this one for the To-do
// Drives the instance named by TERMINAI_CONTROL (set in every TerminAI tab), else the installed app. Prints JSON.
const {readFileSync,readdirSync}=require('node:fs'),{join,resolve}=require('node:path'),{homedir}=require('node:os');
const COMMANDS=['list','open','send','ask','ui','read','close','focus','show','todo','log','team','ask-grok','update','browser'],WRITES=['start','done','reopen','add','about','request','accept','decline','tag'],SWITCHES=['foreground','off','no-enter','shared','personal','open','mine','urgent','restart'];
// Each word after `--` is typed as one shell word, the way TerminalPane quotes a dropped path.
const quote=s=>/^[A-Za-z0-9_@%+=:,./-]+$/.test(s)?s:`'${s.replace(/'/g,`'\\''`)}'`;
function parse(argv){
 const [command,...rest]=argv,flags={},words=[];
 for(let i=0;i<rest.length;i++){
  const a=rest[i];
  if(a==='--'){flags.command=rest.slice(i+1).map(quote).join(' ');break}
  if(!a.startsWith('--')){words.push(a);continue}
  const eq=a.indexOf('='),key=a.slice(2,eq<0?undefined:eq);
  if(SWITCHES.includes(key)){flags[key]=true;continue}
  const value=eq<0?rest[++i]:a.slice(eq+1);if(value===undefined)throw Error(`--${key} needs a value`);flags[key]=value;
 }
 return {command,flags,words};
}
const number=v=>v===undefined?undefined:Number(v);
// A task's topics: its `tags`, then the #hashtags of its title and notes (same rules as src/shared/topics.ts).
const tagOf=v=>{const t=typeof v==='string'?v.trim().replace(/^#+/,'').toLowerCase():'';return /^[a-z0-9_-]+$/.test(t)&&t.length<=32?t:null};
const topicsOf=t=>{const out=(Array.isArray(t.tags)?t.tags:[]).map(tagOf).filter(Boolean);for(const [,h] of `${t.title||''}\n${t.notes||''}`.matchAll(/(?<![\w/#&?=.:-])#([A-Za-z0-9_-]+)/g)){const x=tagOf(h);if(x&&/[a-z_-]/.test(x))out.push(x)}return [...new Set(out)]};
const withTopics=t=>({...t,tags:Array.isArray(t.tags)?t.tags:[],topics:topicsOf(t)});
// The To-do lists without the app: TERMINAI_TASKS_DIR and TERMINAI_TODO_DIR are set in every tab (src/main/todos.ts writes the files).
function todo(flags){
 const data=process.env.TERMINAI_TODO_DIR||join(homedir(),'Library/Application Support/clipwave-term'),json=file=>{try{return JSON.parse(readFileSync(file,'utf8'))}catch{return null}};
 const prefs=json(join(data,'prefs.json'))||{},member=prefs.teamTasks!==false&&/^u:[0-9a-f-]{36}$/.test(prefs.tasksKey||'');
 // A workspace member's Mac keeps the server's copy of the shared page in todos-server (todos.ts), never a build-tasks clone.
 const dir=member?join(data,'todos-server','tasks'):process.env.TERMINAI_TASKS_DIR||join(data,'build-tasks','tasks');
 const user=prefs.tasksUser,key=member?prefs.tasksKey:user;
 if(flags.mine&&!user)throw Error('Choose who you are in the TerminAI To-do sheet first');
 const open=t=>t&&typeof t==='object'&&(!flags.open||t.status!=='done');
 // Same rule as isMine in src/shared/types.ts.
 const keep=t=>open(t)&&(!flags.mine||t.assignee===key||t.assignee==='both'||(t.assignee===null&&t.createdBy===key));
 // The order the To-do sheet shows (rank in TodoSheet.tsx): `order` when set, else creation time, then id.
 const rank=t=>t.order??Date.parse(t.createdAt),byOrder=(a,b)=>rank(a)-rank(b)||(a.id<b.id?-1:a.id>b.id?1:0);
 // Where each image under a note is on disk, for a session that wants to look at it; and the tab of this Mac working on it.
 const known=user==='livio'||user==='ilai',working=(known&&json(join(data,`todos-working-${user}.json`)))||{};
 const withFiles=root=>t=>({...t,...(t.images?.length?{imageFiles:t.images.map(n=>join(root,t.id,n))}:{}),...(t.status==='doing'&&working[t.id]?{session:working[t.id].name}:{})});
 const out={};
 if(!flags.personal){let names=[];try{names=readdirSync(dir).filter(n=>n.endsWith('.json'))}catch{}out.shared=names.map(n=>json(join(dir,n))).filter(keep).sort(byOrder).map(withFiles(join(dir,'..','images'))).map(withTopics)}
 // Private tasks are one file per user, so all of them are the user's own. `list` is the name of the private list they are in
 // (todos-lists-<user>.json; no field: the first one); a deleted list waits a day for Undo and is left out.
 if(!flags.shared){
  const list=known?json(join(data,`todos-personal-${user}.json`)):null,pages=(known&&json(join(data,`todos-lists-${user}.json`)))||[];
  const page=id=>Array.isArray(pages)&&pages.find(p=>p&&p.id===(id||'private')),first=page('private')?.name||'Private';
  out.personal=(Array.isArray(list)?list:[]).filter(t=>open(t)&&!page(t.list)?.deletedAt).sort(byOrder).map(withFiles(join(data,'todo-images'))).map(t=>({...withTopics(t),list:page(t.list)?.name||first}));
 }
 return out;
}
// The To-do as pages, the way the sheet shows them: `to` is what `terminai todo add --to` takes for each.
function map(){
 const data=process.env.TERMINAI_TODO_DIR||join(homedir(),'Library/Application Support/clipwave-term'),json=file=>{try{return JSON.parse(readFileSync(file,'utf8'))}catch{return null}};
 const prefs=json(join(data,'prefs.json'))||{},user=prefs.tasksUser;
 if(user!=='livio'&&user!=='ilai')throw Error('Choose who you are in the TerminAI To-do sheet first');
 const all=todo({open:true}),other=user==='livio'?'ilai':'livio',NAME={livio:'Matteo',ilai:'Ilai'};
 // Every other member of the workspace has a column too (todos-members.json, from the server); a member's own comes first.
 const key=prefs.teamTasks!==false&&/^u:[0-9a-f-]{36}$/.test(prefs.tasksKey||'')?prefs.tasksKey:user;
 const members=(json(join(data,'todos-members.json'))||[]).filter(m=>m&&/^u:/.test(m.key)&&typeof m.name==='string'),first=n=>n.trim().split(/\s+/)[0]||n;
 const short=({id,title,status,notes,product,topics,session})=>({id,title,status,...(notes?{notes}:{}),...(product?{product}:{}),...(topics?.length?{topics}:{}),...(session?{session}:{})});
 const column=(page,to,assignee)=>({page,to,tasks:all.shared.filter(t=>t.assignee===assignee).map(short)});
 let pages=json(join(data,`todos-lists-${user}.json`));pages=(Array.isArray(pages)?pages:[]).filter(p=>p&&p.id&&typeof p.name==='string'&&!p.deletedAt);
 if(!pages.some(p=>p.id==='private'))pages.unshift({id:'private',name:'Private'});
 const mine=members.find(m=>m.key===key),rest=members.filter(m=>m.key!==key).map(m=>column(first(m.name),first(m.name).toLowerCase(),m.key));
 const partners=mine?[column(first(mine.name),first(mine.name).toLowerCase(),key),column('Ilai','ilai','ilai'),column('Together','together','both'),column('Matteo','matteo','livio')]
  :[column(NAME[user],NAME[user].toLowerCase(),user),column('Together','together','both'),column(NAME[other],NAME[other].toLowerCase(),other)];
 return {you:key,
  shared:[...partners,column('Unassigned','unassigned',null),...rest],
  private:pages.map(p=>({page:p.name,to:p.name,about:p.about||null,tasks:all.personal.filter(t=>t.list===p.name).map(short)}))};
}
function request(command,flags,words){
 if(command==='update')return {restart:flags.restart===true};
 // terminai browser [open <url> | start | status]: TerminAI Browser, the Chromium that runs extensions.
 if(command==='browser'){const action=words[0]==='status'?'status':'open',url=words[0]==='open'?words[1]:/^https?:\/\//i.test(words[0]||'')?words[0]:undefined;return {action,...(url?{url}:{}),tab:process.env.TERMINAI_TAB_ID}}
 if(command==='ask-grok')return {question:words.join(' '),agent:flags.agent,bot:flags.bot,tab:process.env.TERMINAI_TAB_ID};
 if(command==='team')return {action:words[0],id:words[1],text:words.slice(2).join(' '),lines:number(flags.lines),products:flags.products,as:flags.as,folder:flags.folder,to:flags.to,off:flags.off===true||flags.off==='true',file:typeof flags.file==='string'?resolve(flags.file):undefined,tab:process.env.TERMINAI_TAB_ID};
 if(command==='log')return words[0]==='hook'?{action:'hook',session:flags.session}:{action:'day',day:words[0]};
 if(command==='task'){
  const action=words[0];
  if(action==='add')return {action,title:words.slice(1).join(' '),to:flags.to,note:flags.note,tags:flags.tags};
  // terminai todo tag <id or title> +seo -onboarding: the changes are the last words that start with + - = or #, the task the words before.
  if(action==='tag'){const rest=words.slice(1);let at=rest.length;while(at>1&&/^[+\-=#]/.test(rest[at-1]))at--;const changes=rest.slice(at);if(!changes.length&&rest.length>1)changes.push(rest[--at]);return {action,task:rest.slice(0,at).join(' '),changes};}
  if(action==='request')return {action,title:words.slice(1).join(' '),note:flags.note,urgent:!!flags.urgent};
  if(action==='accept'||action==='decline')return {action,task:words.slice(1).join(' '),note:flags.note};
  if(action==='about')return {action,list:words[1],text:words.slice(2).join(' ')};
  return {action,task:words.slice(1).join(' '),tab:process.env.TERMINAI_TAB_ID};
 }
 const id=words[0];if(command!=='list'&&command!=='open'&&!id)throw Error(`usage: terminai ${command} ${command==='show'?'<file>':'<id>'}`);
 if(command==='list')return {tab:process.env.TERMINAI_TAB_ID};
 if(command==='open')return {cwd:resolve(flags.cwd||process.cwd()),name:flags.name,group:flags.group,command:flags.command,background:!flags.foreground,cols:number(flags.cols),rows:number(flags.rows)};
 if(command==='send')return {id,text:words.slice(1).join(' '),enter:!flags['no-enter'],tab:process.env.TERMINAI_TAB_ID};
 if(command==='ui')return {panel:words[0],product:flags.product,section:flags.section};
 if(command==='ask')return {id,text:words.slice(1).join(' '),tab:process.env.TERMINAI_TAB_ID};
 if(command==='read')return {id,lines:number(flags.lines),tab:process.env.TERMINAI_TAB_ID};
 if(command==='show')return {path:resolve(words.join(' ')),tab:process.env.TERMINAI_TAB_ID};
 return {id,tab:process.env.TERMINAI_TAB_ID};
}
// The hook: never fails the prompt; prints the hand-off only when there is one.
async function hook(){
 let input='';for await(const part of process.stdin)input+=part;
 let session='';try{session=JSON.parse(input).session_id||''}catch{}
 try{process.argv=[process.argv[0],process.argv[1],'log','hook','--session',session||'none'];await main(true)}catch{}
}
async function main(quiet){
 if(!quiet&&process.argv[2]==='log'&&process.argv[3]==='hook')return hook();
 const {command,flags,words}=parse(process.argv.slice(2));
 if(!COMMANDS.includes(command))throw Error('usage: terminai list|open|send|read|close|focus|show|todo ...');
 if(command==='todo'&&words[0]==='map'){process.stdout.write(JSON.stringify(map(),null,1)+'\n');return}
 if(command==='todo'&&!WRITES.includes(words[0])){process.stdout.write(JSON.stringify(todo(flags),null,1)+'\n');return}
 if(command==='todo'&&!words[1])throw Error(words[0]==='add'?'usage: terminai todo add <title> --to <page> [--note <text>] [--tags seo,onboarding]':words[0]==='tag'?'usage: terminai todo tag <task id or title> +seo -onboarding':words[0]==='about'?'usage: terminai todo about <list> <text>':`usage: terminai todo ${words[0]} <task id or title>`);
 const wire=command==='todo'?'task':command,args=request(wire,flags,words);
 const file=process.env.TERMINAI_CONTROL||join(homedir(),'Library/Application Support/clipwave-term/control.json');
 let config;try{config=JSON.parse(readFileSync(file,'utf8'))}catch{throw Error(`TerminAI is not running (no ${file})`)}
 if(!Number.isInteger(config.port)||!/^[a-f0-9]{64}$/.test(config.token||''))throw Error(`Invalid ${file}`);
 const r=await fetch(`http://127.0.0.1:${config.port}/control`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+config.token},body:JSON.stringify({command:wire,args}),signal:AbortSignal.timeout(30000)})
  .catch(()=>{throw Error(`TerminAI is not answering (${file})`)});
 const data=await r.json().catch(()=>({}));
 if(!r.ok||data.error)throw Error(data.error||`HTTP ${r.status}`);
 if(quiet){if(data.result?.context)process.stdout.write(JSON.stringify({hookSpecificOutput:{hookEventName:'UserPromptSubmit',additionalContext:data.result.context}}));return}
 process.stdout.write(JSON.stringify(data.result,null,1)+'\n');
}
main().catch(e=>{process.stderr.write(JSON.stringify({error:e.message})+'\n');process.exit(1)});

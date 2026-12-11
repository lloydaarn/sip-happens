import {app,BrowserWindow,ipcMain,screen,powerMonitor,Tray,Menu,nativeImage,safeStorage,dialog,clipboard} from 'electron';
import {readFileSync,writeFileSync,renameSync,existsSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID,randomBytes,X509Certificate} from 'node:crypto';
import {createServer} from 'node:https';
import {hostname,networkInterfaces} from 'node:os';
import {execFile} from 'node:child_process';
import {WebSocket,WebSocketServer} from 'ws';
import selfsigned from 'selfsigned';
import {z} from 'zod';
import {Reminder,Settings,defaults,reminderPresentation} from '../packages/core';
import {ConnectionDiagnostics,networkIssue,closeIssues} from '../packages/diagnostics';
import {watchHeartbeat} from '../packages/heartbeat';
import {retireSocket} from '../packages/connection';
import {RemoteDemo,RemoteDemoCommand} from '../packages/remote-demo';
import {DemoSession} from '../packages/demo';
import {autoUpdater} from 'electron-updater';
import {presentOverlay} from './overlay-window';
import {PasswordManager} from '../packages/passwords';
import {ManagementCommand,applyManagement,commandSummary,ClientDetails} from '../packages/management';
import {reminderTiming} from '../packages/timing';
import {setupUpdates} from './updates';
const roles = ['admin', 'client'] as const;
type Role = typeof roles[number];

async function launch() {
 const appData = app.getPath('appData');
 const setupDir = join(appData, 'sip-happens');
 const roleFile = join(setupDir, 'role');
 let role = roles.find(candidate => !app.isPackaged && process.argv.includes(`--role=${candidate}`));
 if (!role && existsSync(roleFile)) {
  const saved = readFileSync(roleFile, 'utf8').trim();
  role = roles.find(candidate => candidate === saved);
 }

 if (app.isPackaged && process.platform === 'win32') app.setAppUserModelId('local.siphappens');
 if (role) app.setName(`Sip Happens ${role}`);
 app.setPath('userData', role ? join(appData, `sip-happens-${role}`) : setupDir);
 if (!app.requestSingleInstanceLock()) {
  app.quit();
  return;
 }
 await app.whenReady();
 if (role) {
  await start(role);
  return;
 }

 const {response} = await dialog.showMessageBox({
  title: 'Sip Happens setup',
  message: 'Choose a role for this PC',
  detail: 'Admin manages reminders and pairs client PCs.\nClient shows reminders and connects to an admin PC.',
  buttons: ['Admin', 'Client', 'Cancel'],
  defaultId: 2,
  cancelId: 2,
  noLink: true,
 });
 const selected = roles[response];
 if (selected) {
  mkdirSync(setupDir, {recursive: true});
  writeFileSync(`${roleFile}.tmp`, `${selected}\n`);
  renameSync(`${roleFile}.tmp`, roleFile);
  // Electron initializes credential storage from the profile before the app is ready.
  app.relaunch({args: [...process.argv.slice(1), '--finish-setup']});
 }
 app.quit();
}

launch().catch(() => {
 dialog.showErrorBox('Sip Happens could not start', 'Unable to save setup or load settings and Windows-protected credentials. See README troubleshooting for recovery.');
 app.exit(1);
});

async function start(role: Role){
 const admin=role==='admin';
 const file=join(app.getPath('userData'),'state.json');
 let db:any=existsSync(file)?JSON.parse(readFileSync(file,'utf8')):{id:randomUUID(),settings:defaults,state:{due:Date.now()+7200000},devices:{},events:[]};
 const save=()=>{writeFileSync(file+'.tmp',JSON.stringify(db));renameSync(file+'.tmp',file);};
 const seal=(x:unknown)=>{if(!safeStorage.isEncryptionAvailable())throw Error('Windows secret storage unavailable');return safeStorage.encryptString(JSON.stringify(x)).toString('base64');};
 const unseal=(x:string)=>JSON.parse(safeStorage.decryptString(Buffer.from(x,'base64')));
 const diagnostics=new ConnectionDiagnostics();
 const passwords=new PasswordManager(()=>db.password,record=>{db.password=record;save();});
 const model=new Reminder(db.state,Settings.parse(db.settings));
 const remoteDemo=new RemoteDemo(model);
 let demo:DemoSession|undefined;
 let main:BrowserWindow, socket:WebSocket|undefined,connected=false,occupied:number[]=[],detectError='',deferred=false,quitting=false,backoff=1000;
 let heartbeat:ReturnType<typeof watchHeartbeat>|undefined;
 const adminAvailable=()=>connected&&!!heartbeat?.isHealthy();
 let presentedOnline=false,presentedSnoozed=false,adminReminderActive=false;
 const readyOverlays=new Set<number>();
 const overlays=new Map<number,BrowserWindow>(),sessions=new Map<string,WebSocket>(),statuses=new Map<string,any>(),seen=new Set<string>(),commands=new Map<string,any>();
 let code='',codeUntil=0,pairAttempts=0,fingerprint='';
 const event=(message:string)=>{db.events=[{time:new Date().toISOString(),message},...db.events].slice(0,200);save();};
 const persist=()=>{db.state=remoteDemo.original?.state||model.state;db.settings=remoteDemo.original?.settings||model.settings;save();};
 const updates=setupUpdates(autoUpdater,app.getVersion(),app.isPackaged,()=>admin||!model.state.reminder,()=>{persist();quitting=true;});
 const loginOptions={path:process.execPath,args:['--startup']};
 if(app.isPackaged&&app.getLoginItemSettings().openAtLogin)app.setLoginItemSettings({...loginOptions,openAtLogin:true});
 const displayDetails=()=>screen.getAllDisplays().map((d,i)=>({id:d.id,label:d.label||'Display '+(i+1),width:d.bounds.width,height:d.bounds.height,primary:d.id===screen.getPrimaryDisplay().id}));
 const clientDetails=()=>({...reminderTiming(model,adminAvailable(),deferred,Date.now()),settings:model.settings,displays:displayDetails(),managementControls:true});
 const adminOverlayEnabled=()=>admin&&db.showClientReminders===true;
 const mirroredReminders=()=>{
  const reminders:{device:string;name:string;reminder:string}[]=[];
  if(adminOverlayEnabled())for(const [device,ws] of sessions){
   const status=statuses.get(device);
   const client=db.devices[device];
   if(ws.readyState===WebSocket.OPEN&&client&&status?.phase==='pending'&&status.reminder){
    reminders.push({device,name:client.name,reminder:status.reminder});
   }
  }
  return reminders;
 };
 const state=()=>({...clientDetails(),paired:!!db.pair,diagnostics:diagnostics.snapshot(),updates:updates.state,startup:app.getLoginItemSettings(loginOptions).openAtLogin,addresses:Object.values(networkInterfaces()).flat().filter(a=>a&&!a.internal&&a.family==='IPv4').map(a=>a!.address),remoteDemo:!!remoteDemo.session,demo:demo?{placement:remoteDemo.simulated?demo.placement:'automatic',offline:demo.offline,graceUntil:demo.graceUntil,lastEvent:demo.lastEvent}:null,role,showClientReminders:adminOverlayEnabled(),configured:!!db.password,connected:adminAvailable(),device:db.id,suspended:!!model.state.reminder&&!adminAvailable(),reminder:model.state.reminder,due:model.state.due,settings:model.settings,deferred,detectError,displays:displayDetails(),fingerprint,code:Date.now()<codeUntil?code:'',port:db.port||9443,devices:Object.entries(db.devices).map(([id,v]:[string,any])=>({id,name:v.name,connected:sessions.has(id),...statuses.get(id)})),commands:[...commands.values()].slice(-30),events:db.events});
 const makeWindow=(overlay=false,bounds?:Electron.Rectangle)=>{const w=new BrowserWindow({width:960,height:800,...bounds,show:false,frame:!overlay,fullscreen:false,roundedCorners:!overlay,movable:!overlay,minimizable:!overlay,maximizable:!overlay,alwaysOnTop:overlay,skipTaskbar:overlay,resizable:true,webPreferences:{preload:join(__dirname,'preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false}});w.setMenu(null);if(overlay)w.setAlwaysOnTop(true,'screen-saver');w.webContents.setWindowOpenHandler(()=>({action:'deny'}));w.webContents.on('will-navigate',e=>e.preventDefault());w.loadFile(join(__dirname,'index.html'),{query:{overlay:String(overlay)}});w.on('close',e=>{if(!quitting){e.preventDefault();if(!overlay)w.hide();}});return w;};
 const report=()=>{if(socket?.readyState===WebSocket.OPEN&&connected)socket.send(JSON.stringify({type:'status',...clientDetails(),version:app.getVersion(),updateStatus:updates.state.status,demo:!!demo,demoControls:true,forceControls:true,forced:!!model.state.forced,demoExpires:remoteDemo.expires,demoEvent:demo?.lastEvent,reminder:model.state.reminder,deferred,game:model.settings.game,settings:model.settings}));};
 const refreshOverlays=()=>{
  const displays=screen.getAllDisplays(),displayIds=displays.map(d=>d.id),now=Date.now();
  const occupiedDisplays=remoteDemo.simulated&&demo?demo.occupied(displayIds):occupied;
  presentedOnline=adminAvailable();
  presentedSnoozed=!!model.state.reminder&&now<(model.state.snoozeUntil||0);
  const reminder=admin?mirroredReminders()[0]?.reminder:model.state.reminder;
  if(admin)adminReminderActive=!!reminder;
  const presentation=reminderPresentation(reminder,admin||presentedOnline,displayIds,occupiedDisplays,model.settings.game,admin?undefined:model.settings.spare,admin?undefined:model.state.snoozeUntil,now);
  deferred=presentation.deferred;
  for(const [id,w] of overlays)if(!presentation.ids.includes(id)){overlays.delete(id);w.destroy();}
  for(const {id,bounds} of displays){
   if(!presentation.ids.includes(id))continue;
   const existing=overlays.get(id);
   if(existing){
    if(readyOverlays.has(existing.id))presentOverlay(existing,bounds,!model.settings.game||!occupiedDisplays.length);
    continue;
   }
   const w=makeWindow(true,bounds),windowId=w.id;
   overlays.set(id,w);
   w.once('closed',()=>readyOverlays.delete(windowId));
   w.once('ready-to-show',()=>{readyOverlays.add(windowId);refreshOverlays();});
  }
 };
 const render=()=>{refreshOverlays();persist();report();};
 const syncAdminOverlay=()=>{if(adminReminderActive!==(mirroredReminders().length>0))refreshOverlays();};
 const updatePresentation=()=>admin?refreshOverlays():render();
 let detecting=false,candidate='',stable=0;
 const resetDetection=()=>{occupied=screen.getAllDisplays().map(d=>d.id);candidate='';stable=Date.now();};
 const send=(ws:WebSocket,x:unknown)=>ws.send(JSON.stringify(x));
 const unlockClient=(device:string,reminder:string|undefined)=>{
  const ws=sessions.get(device);
  if(!reminder||statuses.get(device)?.reminder!==reminder||!ws||ws.readyState!==WebSocket.OPEN)throw Error('No connected pending reminder');
  const command={type:'unlock',id:randomUUID(),device,reminder,expires:Date.now()+15000,outcome:'pending'};
  commands.set(command.id,command);
  send(ws,command);
  setTimeout(()=>{if(command.outcome==='pending')command.outcome='expired';},15000);
 };
 if(admin){
  if(!db.tls){const cert=await selfsigned.generate([{name:'commonName',value:'Sip Happens'}],{days:3650,keySize:2048});db.tls=seal({key:cert.private,cert:cert.cert});save();}
  const tls=unseal(db.tls);fingerprint=new X509Certificate(tls.cert).fingerprint256;
  const server=createServer(tls);const wss=new WebSocketServer({server,maxPayload:16384});
  wss.on('connection',ws=>{
   let identity='';
   const reject=(number:number)=>{diagnostics.set(closeIssues[number]||'PROTOCOL');ws.close(number);};
   const timeout=setTimeout(()=>reject(4005),10000);
   ws.on('message',buffer=>{try{
    const m=JSON.parse(buffer.toString());
    if(!identity){
     if(m.type==='pair'){
      if(++pairAttempts>10)return reject(4003);
      if(!codeUntil||Date.now()>codeUntil)return reject(4001);
      if(m.code!==code||typeof m.name!=='string')return reject(4002);
      identity=randomUUID();const token=randomBytes(32).toString('hex');
      db.devices[identity]={name:m.name.slice(0,100),secret:seal(token)};
      codeUntil=0;event('Device paired');send(ws,{type:'paired',device:identity,token});
     }else if(m.type==='auth'&&typeof m.device==='string'&&db.devices[m.device]&&m.token===unseal(db.devices[m.device].secret)){
      identity=m.device;send(ws,{type:'authenticated'});
     }else return reject(4004);
     clearTimeout(timeout);
     sessions.get(identity)?.close();
     statuses.delete(identity);
     sessions.set(identity,ws);
     syncAdminOverlay();
     watchHeartbeat(ws,()=>{});
     if(db.devices[identity].updateRequested)send(ws,{type:'update_now'});
     return;
    }
    if(sessions.get(identity)!==ws||!db.devices[identity])return;
    if(m.type==='update_ack'){delete db.devices[identity].updateRequested;save();}
    if(m.type==='status'){
     const details=ClientDetails.safeParse(m);
     statuses.set(identity,{...(details.success?details.data:{}),receivedAt:Date.now(),version:typeof m.version==='string'?m.version.slice(0,40):'Unknown',updateStatus:typeof m.updateStatus==='string'?m.updateStatus.slice(0,80):'',forceControls:m.forceControls===true,forced:m.forced===true,demoControls:m.demoControls===true,demoExpires:typeof m.demoExpires==='number'?m.demoExpires:0,demoEvent:typeof m.demoEvent==='string'?m.demoEvent.slice(0,30):'',demo:m.demo===true,reminder:typeof m.reminder==='string'?m.reminder:undefined,deferred:m.deferred===true,game:m.game===true,lastSeen:new Date().toISOString()});
     syncAdminOverlay();
    }
    if(m.type==='ack'){
     const c=commands.get(m.id);
     if(c&&c.device===identity&&(c.type==='force_reminder'||c.type==='manage'||c.reminder===m.reminder)&&c.outcome==='pending'){
      c.outcome=m.outcome==='acknowledged'?'acknowledged':'rejected';
      if(c.type==='manage')c.reason=['Invalid command','Stale or unauthorized command','End the demo first','Snooze already used or reminder changed','Password operation could not be applied'].includes(m.reason)?m.reason:'';
      if(c.type==='force_reminder'&&typeof m.reminder==='string')c.reminder=m.reminder;
      event((c.type==='force_reminder'?'Force reminder ':'Command ')+c.outcome);
     }
    }
   }catch{reject(4006);}});
   ws.on('close',()=>{
    clearTimeout(timeout);
    if(sessions.get(identity)!==ws)return;
    sessions.delete(identity);
    for(const c of commands.values())if(c.device===identity&&c.outcome==='pending')c.outcome='disconnected';
    syncAdminOverlay();
   });
   ws.on('error',()=>{});
  });
  diagnostics.endpoint=`0.0.0.0:${db.port||9443}`;server.on('error',(e:NodeJS.ErrnoException)=>{diagnostics.set(e.code==='EADDRINUSE'?'PORT_IN_USE':'BIND_FAILED');});server.listen(db.port||9443,'0.0.0.0',()=>diagnostics.set('LISTENING'));
 }else{
  let retry:ReturnType<typeof setTimeout>|undefined;let cancelAttempt=()=>{};
  const connect=(pair?:any)=>{clearTimeout(retry);cancelAttempt();heartbeat?.stop();heartbeat=undefined;render();if(demo?.offline)return;let p=pair;try{p=p||(db.pair?unseal(db.pair):null);}catch{diagnostics.set('CREDENTIALS');return;}if(!p)return;retireSocket(socket);connected=false;diagnostics.begin(p.host,p.port);let failed=false,authenticated=false;const fail=(issue:Parameters<ConnectionDiagnostics['set']>[0])=>{if(!failed){failed=true;diagnostics.set(issue);}};const ws=socket=new WebSocket(`wss://${p.host}:${p.port}`,{rejectUnauthorized:false,maxPayload:16384,handshakeTimeout:10000});
   const authTimer=setTimeout(()=>{fail('AUTH_TIMEOUT');ws.close();},12000);cancelAttempt=()=>clearTimeout(authTimer);ws.once('close',()=>clearTimeout(authTimer));
   ws.on('open',()=>{const cert=(ws as any)._socket.getPeerCertificate();if(cert.fingerprint256?.replaceAll(':','').toLowerCase()!==p.fingerprint.replaceAll(':','').toLowerCase()){fail('FINGERPRINT');ws.close();return;}diagnostics.set('AUTHENTICATING');send(ws,pair?{type:'pair',code:p.code,name:hostname()}:{type:'auth',device:p.device,token:p.token});});
   ws.on('message',async buffer=>{try{const m=JSON.parse(buffer.toString());if(m.type==='paired'&&pair){db.id=m.device;db.pair=seal({...p,code:undefined,device:m.device,token:m.token});save();connected=true;authenticated=true;heartbeat?.stop();heartbeat=watchHeartbeat(ws,()=>{connected=false;diagnostics.set('HEARTBEAT_TIMEOUT');render();});clearTimeout(authTimer);backoff=1000;diagnostics.retryAt=null;diagnostics.set('CONNECTED');render();}else if(m.type==='authenticated'){connected=true;authenticated=true;heartbeat?.stop();heartbeat=watchHeartbeat(ws,()=>{connected=false;diagnostics.set('HEARTBEAT_TIMEOUT');render();});clearTimeout(authTimer);backoff=1000;diagnostics.retryAt=null;diagnostics.set('CONNECTED');render();}else if(connected&&m.type==='update_now'){send(ws,{type:'update_ack'});await updates.force();}else if(connected&&m.type==='manage'){const result=await applyManagement(m,db.id,Date.now(),seen,model,passwords,!!remoteDemo.session);render();send(ws,{type:'ack',id:m.id,...result});}else if(connected&&m.type==='force_reminder'){const outcome=model.forceCommand(m,db.id,Date.now(),seen,()=>{remoteDemo.stop();demo=undefined;});render();send(ws,{type:'ack',id:m.id,reminder:model.state.reminder,outcome});}else if(connected&&m.type==='demo'){const outcome=remoteDemo.apply(m,db.id,Date.now(),seen);demo=remoteDemo.session;render();send(ws,{type:'ack',id:m.id,outcome});}else if(connected&&m.type==='unlock'){const outcome=model.command(m,db.id,Date.now(),seen);render();send(ws,{type:'ack',id:m.id,reminder:m.reminder,outcome});}else if(connected&&m.type==='settings'){if(remoteDemo.session)return;model.settings=Settings.parse(m.settings);if(model.settings.game)occupied=screen.getAllDisplays().map(d=>d.id);render();}}catch{fail('PROTOCOL');ws.close();}});
   ws.on('error',error=>fail(networkIssue(error)));ws.on('close',number=>{clearTimeout(authTimer);heartbeat?.stop();const wasConnected=connected||authenticated;connected=false;if(remoteDemo.session){remoteDemo.stop();demo=undefined;}render();if(demo?.offline){diagnostics.set('OFFLINE');return;}if(diagnostics.current.code!=='HEARTBEAT_TIMEOUT')fail(closeIssues[number]||'CLOSED');if(db.pair&&(!pair||wasConnected)&&!['FINGERPRINT','AUTH_REJECTED','CREDENTIALS'].includes(diagnostics.current.code)){diagnostics.retryAt=Date.now()+backoff;retry=setTimeout(()=>connect(),backoff);backoff=Math.min(backoff*2,30000);}});
  };(globalThis as any).pair=connect;connect();
 }
 main=makeWindow();const showMain=()=>{main.restore();main.show();main.focus();};// Launching a shortcut again keeps the dashboard in the tray.
 if(process.argv.includes('--finish-setup'))main.once('ready-to-show',showMain);
 app.on('before-quit',()=>{quitting=true;});
 const tray=new Tray(nativeImage.createFromPath(join(__dirname,'assets','tray.png')));tray.setToolTip('Sip Happens');tray.setContextMenu(Menu.buildFromTemplate([{label:'Open Sip Happens',click:showMain},{label:'Exit',click:()=>{if(admin||!model.state.reminder)app.quit();}}]));tray.on('click',showMain);tray.on('double-click',showMain);
 ipcMain.handle('sip',async(e,action,data)=>{if(!BrowserWindow.fromWebContents(e.sender)||e.senderFrame!==e.sender.mainFrame)throw Error('Unauthorized sender');const isOverlay=[...overlays.values()].some(w=>w.webContents===e.sender);if(isOverlay&&!(admin?['state','unlock']:['state','password','snooze',...(remoteDemo.session?['stopDemo']:[])]).includes(action))throw Error('Not permitted');
  if(action==='state')return admin&&isOverlay?{role,updates:{version:app.getVersion()},mirroredReminders:mirroredReminders()}:state();
  if(action==='showClientReminders'&&admin){
   const enabled=z.boolean().parse(data);
   if(enabled===adminOverlayEnabled())return;
   db.showClientReminders=enabled;
   save();
   if(enabled)resetDetection();else detectError='';
   refreshOverlays();
   return;
  }
  if(action==='stopDemo'&&!admin&&remoteDemo.session){remoteDemo.stop();demo=undefined;render();return;}
  if(action==='demoClient'&&admin){
   const input=z.object({device:z.string().uuid(),event:RemoteDemoCommand.shape.event}).parse(data);
   const ws=sessions.get(input.device);if(!ws||ws.readyState!==WebSocket.OPEN)throw Error('Connect the client before using demo controls');
   if(!statuses.get(input.device)?.demoControls)throw Error('Update the client to 0.1.3 or newer');
   const c={type:'demo',id:randomUUID(),device:input.device,event:input.event,expires:Date.now()+15000,outcome:'pending'};
   commands.set(c.id,c);send(ws,c);setTimeout(()=>{if(c.outcome==='pending')c.outcome='expired';},15000);return;
  }
  if(action==='password'&&!admin){const reminder=model.state.reminder;const result=await passwords.authenticate(z.string().max(256).parse(data));if(result==='verified')model.unlock(reminder!,Date.now());render();return;}
  if(action==='changePassword'&&!admin){const input=z.object({current:z.string().max(256),next:z.string().min(10).max(256)}).parse(data);await passwords.change(input.current,input.next);report();return;}
  if(action==='snooze'&&!admin){if(!adminAvailable())throw Error('Reminders are already paused while admin is offline');if(remoteDemo.session)throw Error('End the demo before snoozing');if(!model.snooze(z.string().uuid().parse(data),Date.now(),300))throw Error('This reminder was already snoozed or has changed');render();return;}
  if(action==='manageClient'&&admin){const command=ManagementCommand.parse({...data,type:'manage',id:randomUUID(),expires:Date.now()+15000});const ws=sessions.get(command.device);if(!ws||ws.readyState!==WebSocket.OPEN)throw Error('Client offline');if(!statuses.get(command.device)?.managementControls)throw Error('Update this client before using management controls');const summary=commandSummary(command);commands.set(command.id,summary);send(ws,command);setTimeout(()=>{if(summary.outcome==='pending')summary.outcome='expired';},15000);return;}
  if(action==='pair'&&!admin){const p=z.object({host:z.string().trim().regex(/^[a-zA-Z0-9.-]+$/),port:z.coerce.number().int().min(1).max(65535),fingerprint:z.string().trim().regex(/^(?:[a-fA-F0-9]{2}:?){32}$/),code:z.string().trim().length(6)}).parse(data);(globalThis as any).pair(p);return;}
  if(action==='pairCode'&&admin){code=String(100000+randomBytes(4).readUInt32BE()%900000);codeUntil=Date.now()+120000;pairAttempts=0;return;}
  if(action==='forceReminder'&&admin){const device=z.string().uuid().parse(data);const ws=sessions.get(device);if(!ws||ws.readyState!==WebSocket.OPEN)throw Error('Connect the client before triggering a reminder');if(!statuses.get(device)?.forceControls)throw Error('Update this client to 0.1.7 or newer before triggering a force reminder');const c={type:'force_reminder',id:randomUUID(),device,expires:Date.now()+15000,outcome:'pending'};commands.set(c.id,c);send(ws,c);setTimeout(()=>{if(c.outcome==='pending')c.outcome='expired';},15000);return;}
  if(action==='unlock'&&admin){
   if(isOverlay){
    const {device,reminder}=z.object({device:z.string().uuid(),reminder:z.string().uuid()}).parse(data);
    if(!mirroredReminders().some(item=>item.device===device&&item.reminder===reminder))throw Error('This reminder is no longer active');
    unlockClient(device,reminder);
   }else{
    const device=z.string().uuid().parse(data);
    unlockClient(device,statuses.get(device)?.reminder);
   }
   return;
  }
  if(action==='revoke'&&admin){const id=z.string().uuid().parse(data);delete db.devices[id];sessions.get(id)?.close();syncAdminOverlay();event('Device revoked');return;}
  if(action==='settings'){if(admin){const id=z.string().uuid().parse(data.device);if(!sessions.has(id))throw Error('Client offline');send(sessions.get(id)!,{type:'settings',settings:Settings.parse(data.settings)});}else{if(db.pair)throw Error('Paired schedules are controlled by the admin');const next=Settings.parse(data);if(next.minutes!==model.settings.minutes&&!model.state.reminder)model.state={...model.state,due:Date.now()+next.minutes*60000};model.settings=next;if(model.settings.game)occupied=screen.getAllDisplays().map(d=>d.id);render();}return;}
  if(action==='copyDiagnostics'){clipboard.writeText(JSON.stringify({app:'Sip Happens',version:app.getVersion(),role,platform:process.platform,osRelease:(await import('node:os')).release(),demo:!!remoteDemo.session,connected:adminAvailable(),diagnostics:diagnostics.snapshot()},null,2));return;}
  if(action==='retryConnection'&&!admin){(globalThis as any).pair();return;}
  if(action==='copyFingerprint'&&admin){clipboard.writeText(fingerprint);return;}
  if(action==='forceUpdates'&&admin){for(const [id,device] of Object.entries(db.devices) as [string,any][]){device.updateRequested=true;const ws=sessions.get(id);if(ws?.readyState===WebSocket.OPEN)send(ws,{type:'update_now'});}event('Immediate update requested for admin and paired clients');await updates.force();return;}
  if(action==='checkUpdates'){await updates.check();return;}
  if(action==='installUpdate'){updates.install();return;}
  if(action==='startup'){if(!app.isPackaged)throw Error('Enable startup in the installed app');app.setLoginItemSettings({...loginOptions,openAtLogin:z.boolean().parse(data)});return;}
  throw Error('Unknown action');
 });
 let elapsed=performance.now(),wall=Date.now(),grace=0;powerMonitor.on('resume',()=>{elapsed=performance.now();wall=Date.now();grace=Date.now()+15000;});
 setInterval(()=>{if(!admin&&(presentedOnline!==adminAvailable()||presentedSnoozed!==(!!model.state.reminder&&Date.now()<(model.state.snoozeUntil||0))))render();if(remoteDemo.tick(Date.now())){demo=undefined;render();}if(!admin&&(db.password||remoteDemo.session)){const now=performance.now();wall+=now-elapsed;elapsed=now;if(Date.now()>Math.max(grace,demo?.graceUntil||0)){const before=model.state.reminder;model.tick(wall,new Date().getHours(),adminAvailable());if(before!==model.state.reminder)render();}tray.setToolTip(!adminAvailable()?'Sip Happens: reminders paused while admin is offline':Date.now()<(model.state.snoozeUntil||0)?'Sip Happens: reminder snoozed for up to 5 minutes':model.state.reminder?'Sip Happens: reminder pending':`Sip Happens: next ${new Date(model.state.due).toLocaleTimeString()}`);}report();},1000);
 setInterval(()=>{if((admin&&!adminOverlayEnabled())||remoteDemo.simulated||detecting||!model.settings.game)return;detecting=true;execFile('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',(app.isPackaged?join(process.resourcesPath,'detect.ps1'):join(__dirname,'detect.ps1')),String(process.pid)],{timeout:8000,windowsHide:true},(err,out)=>{detecting=false;if((admin&&!adminOverlayEnabled())||remoteDemo.simulated)return;if(err){detectError='Full-screen detection unavailable; reminders deferred in Game Mode';occupied=screen.getAllDisplays().map(d=>d.id);updatePresentation();return;}try{const rects=JSON.parse(out.trim()||'[]');const ids=screen.getAllDisplays().filter(d=>rects.some((r:any)=>{const b=screen.screenToDipRect(null,r);return Math.abs(b.x-d.bounds.x)<4&&Math.abs(b.y-d.bounds.y)<4&&Math.abs(b.width-d.bounds.width)<4&&Math.abs(b.height-d.bounds.height)<4;})).map(d=>d.id);const key=ids.join();if(key!==candidate){candidate=key;stable=Date.now();}else if(Date.now()-stable>1500&&occupied.join()!==key){occupied=ids;updatePresentation();}detectError='';}catch{detectError='Invalid detector result';}});},2000);
 const displaysChanged=()=>{if(model.settings.game)resetDetection();updatePresentation();};screen.on('display-added',displaysChanged);screen.on('display-removed',displaysChanged);screen.on('display-metrics-changed',displaysChanged);if(model.settings.game)resetDetection();render();
}

import fs from 'node:fs'
const base='file:///'+process.argv[2].replaceAll('\\','/')
const S=(n,h,q='',size)=>({n,h,q,size})
const v=[...['general','notify','voice','ai','data','info'].map(c=>S('settings-'+c,'settings-'+c)),S('settings-notify-a','settings-notify','surface=a'),S('settings-voice-adv','settings-voice','adv',[1100,900]),S('chats','chats'),S('chats-menu','chats','menu'),S('chats-error','chats','err'),S('profile','profile'),S('profile-full','profile','',[1100,1180]),S('drawer','drawer'),S('call','call','',[480,688]),S('call-settings','call','sheet',[480,688]),S('ringing','ringing','',[340,150]),S('first','first'),S('w420-settings-list','settings-general','side=list',[420,728]),S('w420-settings-ai','settings-ai','',[420,728]),S('w420-settings-notify','settings-notify','',[420,728]),S('w420-chats','chats','',[420,728]),S('w420-profile','profile','',[420,728]),S('w420-drawer','drawer','',[420,728]),S('w1920-settings','settings-notify','',[1920,1000])]
const out=[]
for(const t of ['dark','light'])for(const x of v)out.push({name:`${t}/${x.n}`,url:`${base}?theme=${t}${x.q?'&'+x.q:''}#${x.h}`,size:x.size,dark:t==='dark'})
for(const x of ['settings-general','chats','profile','drawer'])out.push({name:'zoom200/'+x,url:`${base}?theme=dark#${x}`,size:[1100,728],zoom:2,dark:true})
fs.writeFileSync('after.json',JSON.stringify(out))

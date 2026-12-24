const {spawn}=require('child_process');
const fs=require('fs');
const path=require('path');
const PORT=process.env.PORT||3100;
const exe='C:\\Program Files (x86)\\cloudflared\\cloudflared.exe';
if(!fs.existsSync(exe)){console.error('cloudflared is not installed');process.exit(1)}
const child=spawn(exe,['tunnel','--url','http://127.0.0.1:'+PORT],{windowsHide:false});
let saved='';
function take(buf){
 const text=String(buf);
 process.stdout.write(text);
 const m=text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
 if(m&&m[0]!==saved){
  saved=m[0];
  fs.mkdirSync(path.join(__dirname,'data'),{recursive:true});
  fs.writeFileSync(path.join(__dirname,'data','public-url.txt'),saved+'\n');
  console.log('\nStaff website: '+saved+'/back');
  console.log('On the BUSY laptop, put this address in BUSY-LAPTOP config and start START.bat');
  console.log(saved+'\n');
 }
}
child.stdout.on('data',take);
child.stderr.on('data',take);
child.on('exit',code=>process.exit(code||0));

import {wrapLine} from './wrap.js'
import path from 'node:path'
import {local,list,archive,connect,sub,copy,remove,rename,mkdir,pack,preview} from './files.js'
import {decodeCP437} from './vendor/src/term/cp437.js'

const clean=s=>String(s).replace(/[^ -~]/g,'?')
const size=n=>n<1024?String(n):n<1048576?Math.ceil(n/1024)+'K':(n/1048576).toFixed(1)+'M'
const clamp=(n,max)=>Math.max(0,Math.min(max,n))
const actions=['Help','Name','View','ZIP','Copy','Move','MkDir','Del','FTP','Quit']
const parent={name:'..',dir:true,up:true}
function pane(root){return {root,rows:[],marked:new Set(),i:0,top:0}}
function close(p){p.root.client?.close();p.root.zip?.close()}
async function load(p,root=p.root){
  const entries=await list(root)
  entries.sort((a,b)=>Number(b.dir)-Number(a.dir)||a.name.localeCompare(b.name))
  if(root!==p.root){p.i=p.top=0;p.root=root}
  p.rows=[parent,...entries]
  p.i=clamp(p.i,entries.length)
  p.marked.clear();p.filter=null
}
function lines(data,width,hex,encoding){
  if(hex){
    const out=[]
    for(let i=0;i<data.length;i+=16){
      const row=data.subarray(i,i+16)
      out.push(i.toString(16).padStart(6,'0')+'  '+[...row].map(n=>n.toString(16).padStart(2,'0')).join(' ').padEnd(48)+' '+row.toString('latin1').replace(/[^ -~]/g,'.'))
    }
    return out
  }
  let str=data.toString('utf8')
  if(str.includes('\ufffd'))str=decodeCP437(data)
  return str.replace(/\x1b\[[0-9;?]*[A-Za-z]/g,'').replace(/\r\n?/g,'\n').replace(/\t/g,'    ')
    .split('\n').flatMap(line=>wrapLine(line,width,encoding))
}

export async function commander(ui){
  const {left=process.cwd(),right=process.cwd(),ftp}=ui.services
  const panes=[pane(local(left)),pane(local(right))]
  await Promise.all(panes.map(p=>load(p)))
  const pointer=ui.capabilities?.pointer===false?null:ui.openPointer?.()
  let active=0,msg='Tab switches panes   Space marks   Enter opens   F1 help',revision=0,lastClick=null
  const show=()=>pointer?pointer.flush(++revision):ui.flush()
  const read=async()=>{
    while(true){
      const e=pointer?await pointer.read():{key:await ui.key()}
      if(e?.key)return e.key
      if(e?.action==='wheel'||(e?.action==='press'&&e.button===0))return e
    }
  }
  const bar=(y,text,fg=15,bg=4)=>ui.screen.put(0,y,clean(text).slice(0,ui.cols).padEnd(ui.cols),{fg,bg})
  async function ask(label,initial='',secret=false){
    let val=initial
    while(true){
      const str=label+' > '+(secret?'*'.repeat(val.length):val)+'_'
      bar(ui.rows-1,str.slice(-ui.cols),0,11);show()
      const k=await read()
      if(k.name==='escape')return null
      if(k.name==='enter')return val
      if(k.name==='backspace')val=val.slice(0,-1)
      if(k.name==='char'&&!k.ctrl&&/^[ -~]$/.test(k.ch)&&val.length<255)val+=k.ch
    }
  }
  async function viewer(title,data){
    let top=0,hex=data?.includes(0),cached,profile
    while(true){
      const h=Math.max(1,ui.rows-2),s=ui.screen
      const encoding=ui.capabilities?.encoding
      const next=[ui.cols,hex,encoding].join('/')
      // A preview owns its immutable byte snapshot until the viewer closes.
      if(data&&profile!==next){
        cached=lines(data,Math.max(1,ui.cols-1),hex,encoding)
        profile=next
      }
      const body=data?cached:[
        ' NAVIGATION',pointer?' Tab or click a pane to focus. Arrows and PgUp/PgDn scroll.':' Tab changes pane. Arrows and PgUp/PgDn scroll.',
        pointer?' Enter or double click opens folders, ZIPs and files. Backspace goes up.':' Enter opens folders, ZIPs and files. Backspace goes up.',
        pointer?' Space marks files. Click the first column to mark. R refreshes.':' Space marks files. R refreshes.',
        pointer?' Type / to filter. Esc clears the filter. F1-F10 or click the footer.':' Type / to filter. Esc clears the filter. Use F1-F10.',
        '', ' FILES',' F2 Rename   F3 Preview   F4 Pack selected local items into the other pane',
        ' F5 Copy marked items or current item. In a ZIP, F5 extracts.',
        ' F6 Move one file   F7 Create folder   F8 Delete file or empty folder',
        ' F9 Connect the active pane to FTP, or disconnect it. F10 or Q quits.',
        ' File changes never intentionally replace an existing destination.',
        '', ' PREVIEW',' H toggles hex and text. Escape or Q returns.',
        ' Remote preview is limited to 64 KiB. Copy larger files locally.']
      top=clamp(top,body.length-h)
      s.clear();bar(0,' '+title+'   '+(top+1)+'/'+body.length,0,14)
      body.slice(top,top+h).forEach((l,i)=>s.put(0,i+1,data&&!hex?l:l.slice(0,ui.cols),{fg:7}))
      bar(ui.rows-1,data?' H text/hex    PgUp PgDn scroll    Esc back':' Esc back')
      show()
      const k=await read()
      if(k.name==='escape'||k.ch==='q'||k.row===ui.rows-1)return
      if(k.ch==='h'&&data){hex=!hex;top=0}
      if(k.name==='home')top=0
      if(k.name==='end')top=body.length
      top+=k.deltaRows||({up:-1,down:1,pageup:-h,pagedown:h}[k.name]||0)
    }
  }
  async function enter(p,e){
    const r=p.root
    if(e.up){
      if(p.back&&(!r.dir||r.dir===p.base)){close(p);return p.back}
      await load(p,{...r,dir:r.kind==='disk'?path.dirname(r.dir):r.kind==='ftp'?path.posix.dirname(r.dir):r.dir.replace(/[^/]+\/$/,'')})
    }else if(e.dir)await load(p,sub(r,e.name))
    else if(r.kind==='disk'&&/\.zip$/i.test(e.name)){
      const z=pane(await archive(path.join(r.dir,e.name)))
      z.back=p;await load(z);return z
    }else await viewer(e.name,await preview(r,e))
    return p
  }
  try{
    while(true){
      const {cols,rows,screen:s}=ui,w=Math.floor(cols/2),h=rows-6
      const small=cols<80||rows<14
      s.clear();s.hideCursor()
      if(small)bar(0,'Resize to 80x14 or Q to quit')
      else{
        bar(0,' TAF / COMMANDER     '+(active?'RIGHT':'LEFT')+'   |   '+(pointer?'MOUSE + KEYS':'KEYBOARD'),0,14)
        panes.forEach((p,i)=>{
          const x=i*w,r=p.root
          const label=r.kind==='disk'?'DISK':r.kind==='zip'?'ZIP':r.secure?'FTPS':'FTP'
          const full=(r.file?r.file+'!':r.host||'')+r.dir
          const put=(y,t,fg,bg=0)=>s.put(x,y,clean(t).slice(0,w-1).padEnd(w-1),{fg,bg})
          put(1,' '+label+' '+full.slice(8-w),i===active?0:15,i===active?11:4)
          put(2,'    NAME'.padEnd(w-11)+'      SIZE',14)
          p.top=clamp(Math.min(p.i,Math.max(p.top,p.i-h+1)),p.rows.length-h)
          p.rows.slice(p.top,p.top+h).forEach((e,j)=>{
            const sel=j+p.top===p.i,marked=p.marked.has(e.name)
            const name=clean(e.name)
            const display=name.length>w-15?name.slice(0,w-23)+'~'+name.slice(-7):name
            const text=(marked?'* ':'  ')+(e.dir?'/ ':'  ')+display.padEnd(w-15)+(e.dir?'<DIR>':size(e.size)).padStart(9)
            put(3+j,text,sel&&i===active?0:marked?11:e.dir?14:7,sel?i===active?14:4:0)
          })
          put(rows-3,' '+(p.rows.length-1)+' items / '+p.marked.size+' marked '+(p.filter?'/ '+p.filter:''),11,4)
        })
        bar(rows-2,' '+msg,15,0)
        actions.forEach((a,i)=>s.put(i*8,rows-1,((i+1)+' '+a).padEnd(8),{fg:i%2?0:15,bg:i%2?7:4}))
      }
      show()
      const k=await read()
      let cmd=k.ch?.toLowerCase()||k.name
      if(cmd==='q'||cmd==='f10')return
      if(small)continue
      if(k.action){
        if(k.row===rows-1&&k.col<80)cmd='f'+(1+Math.floor(k.col/8))
        else{
          active=k.col<w?0:1
          const pane=panes[active],index=pane.top+k.row-3
          if(k.action==='wheel')cmd=k.deltaRows>0?'down':'up'
          else if(k.row>=3&&k.row<rows-3&&pane.rows[index]){
            pane.i=index
            const now=Date.now()
            cmd=k.col%w<2?' ':lastClick?.pane===pane&&lastClick.index===index&&now-lastClick.time<450?'enter':null
            lastClick=cmd?null:{pane,index,time:now}
          }else continue
        }
      }else lastClick=null
      const p=panes[active],other=panes[1-active],r=p.root,e=p.rows[p.i]
      msg=e.name
      try{
        if(cmd==='f10')return
        if(cmd==='tab'||cmd==='backtab')active=1-active
        if(cmd==='left'||cmd==='right')active=Number(cmd==='right')
        if(['up','down','pageup','pagedown','home','end'].includes(cmd)){
          p.i=clamp(p.i+({up:-1,down:1,pageup:-h,pagedown:h,home:-Infinity,end:Infinity}[cmd]),p.rows.length-1)
          msg=p.rows[p.i].name
        }
        if(cmd===' '&&!e.up)p.marked.has(e.name)?p.marked.delete(e.name):p.marked.add(e.name)
        if(cmd==='enter'||cmd==='backspace')panes[active]=await enter(p,cmd==='backspace'?parent:e)
        if(cmd==='r'||cmd==='escape')await load(p)
        if(cmd==='/'){
          const q=await ask('Filter')
          if(q!==null){await load(p);p.filter=q;p.rows=p.rows.filter(f=>f.up||f.name.toLowerCase().includes(q.toLowerCase()));p.i=0}
        }
        if(cmd==='f1')await viewer('KEYS / COMMANDER')
        if(cmd==='f3'&&!e.dir)await viewer(e.name,await preview(r,e))
        if(cmd==='f9'){
          if(r.kind==='ftp'){close(p);panes[active]=p.back;continue}
          if(r.kind==='zip')throw Error('Exit ZIP first')
          const host=await ask('FTP host',ftp?.host||'')
          if(!host)continue
          const port=await ask('Port',String(ftp?.port||21))
          if(!port)continue
          const mode=await ask('Explicit TLS? Y or N (plain FTP exposes credentials)',ftp?.secure===false?'N':'Y')
          if(!/^[yn]$/i.test(mode||''))continue
          const user=await ask('User',ftp?.user||'anonymous')
          if(!user)continue
          const password=await ask('Password','',true)
          if(password===null)continue
          const z=pane(await connect({host,port:Number(port),secure:mode.toLowerCase()==='y',user,password}))
          z.back=p;z.base=z.root.dir
          try{await load(z);panes[active]=z}catch(error){close(z);throw error}
        }
        if(!['f2','f4','f5','f6','f7','f8'].includes(cmd))continue
        const items=p.marked.size?p.rows.filter(f=>p.marked.has(f.name)):[e]
        if(cmd!=='f7'&&items.some(f=>f.up))throw Error('Choose an item first')
        if(['f2','f6','f8'].includes(cmd)&&(items.length!==1||items[0]!==e))throw Error('Clear marks and highlight one item')
        if(cmd==='f2'||cmd==='f7'){
          const n=await ask(cmd==='f2'?'Rename':'New folder',cmd==='f2'?e.name:'')
          if(!n)continue
          if(cmd==='f2')await rename(r,e,n);else await mkdir(r,n)
        }
        if(cmd==='f4'){
          const n=await ask('ZIP name in opposite pane')
          if(!n)continue
          await pack(r,other.root,items,/\.zip$/i.test(n)?n:n+'.zip')
        }
        if(cmd==='f5'||cmd==='f6'){
          if(cmd==='f6'&&(e.dir||r.kind==='zip'))throw Error('Move supports single files outside ZIPs')
          if(cmd==='f6'&&await ask('Move '+e.name+'? Type YES')!=='YES')continue
          for(const item of items){
            bar(rows-2,' Copying '+item.name+' ...',11,0)
            show()
            await copy(r,other.root,item)
          }
          if(cmd==='f6')await remove(r,e)
        }
        if(cmd==='f8'){
          if(await ask('Delete '+e.name.slice(0,42)+'? Type YES')!=='YES')continue
          await remove(r,e)
        }
        await Promise.all(panes.map(x=>load(x)))
        msg='Done'
      }catch(error){msg='! '+error.message}
    }
  }finally{pointer?.close();panes.forEach(close)}
}

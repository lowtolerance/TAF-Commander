import './check-host.mjs'
import './check-rbi.mjs'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {createInterface} from 'node:readline'
import {local,copy,rename,remove,archive,sub,preview,pack,list,leaf,mkdir,connect} from './files.js'
import {commander} from './commander.js'
import {TerminalSession} from './vendor/src/session/index.js'
import {MemoryTransport} from './vendor/src/transport/memory.js'
import {makeCaps} from './vendor/src/term/caps.js'
import {runApp} from './vendor/src/runtime/index.js'

async function fixture(t){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cmd-'))
  t.after(()=>fs.rm(dir,{recursive:true,force:true,maxRetries:5}))
  const a=local(path.join(dir,'left')),b=local(path.join(dir,'right'))
  for(const p of [a,b])await fs.mkdir(p.dir)
  await fs.writeFile(path.join(a.dir,'hello.txt'),'hello')
  return [a,b]
}
test('copy, rename, preview, delete, refuse collisions and recursive self-copy',async t=>{
  const [a,b]=await fixture(t),[e]=await list(a)
  await copy(a,b,e)
  await assert.rejects(copy(a,b,e))
  await rename(b,e,'other.txt')
  const [f]=await list(b)
  assert.equal((await preview(b,f)).toString(),'hello')
  await remove(b,f)
  await mkdir(a,'folder')
  await assert.rejects(copy(a,sub(a,'folder'),{name:'folder',dir:true}))
  for(const name of ['..','/tmp/a','../b','..\\bad','a\r\nDELE x','NUL'])assert.throws(()=>leaf(name))
})
test('ZIP packs, lists, previews and extracts a nested directory',async t=>{
  const [a,b]=await fixture(t)
  await mkdir(a,'nested')
  await copy(a,sub(a,'nested'),(await list(a)).find(e=>!e.dir))
  await pack(a,b,await list(a),'example.zip')
  const zip=await archive(path.join(b.dir,'example.zip'))
  try{
    const folder=(await list(zip)).find(e=>e.dir),inner=sub(zip,'nested')
    assert.equal((await preview(inner,(await list(inner))[0])).toString(),'hello')
    await copy(zip,b,folder)
    assert.equal(await fs.readFile(path.join(b.dir,'nested','hello.txt'),'utf8'),'hello')
  }finally{zip.zip.close()}
})
test('SGR click, keyboard copy and pane switching through TAF',async t=>{
  const [a,b]=await fixture(t)
  const wire=new MemoryTransport({caps:makeCaps('modern',{mouse:'sgr'}),capacity:40})
  const s=new TerminalSession(wire)
  try{
    const run=runApp(s,commander,{left:a.dir,right:b.dir})
    await new Promise(resolve=>setTimeout(resolve,100))
    wire.send(Buffer.from('\x1b[<0;8;5M\x1b[<0;8;5m\x1b[15~\tq'))
    await run
    assert.equal(await fs.readFile(path.join(b.dir,'hello.txt'),'utf8'),'hello')
  }finally{s.close()}
})
test('loopback FTP upload, preview, rename, download and delete',{skip:!process.env.TEST_FTP,timeout:20000},async t=>{
  const [a,b]=await fixture(t)
  const root=path.join(a.dir,'ftp')
  await fs.mkdir(root)
  const proc=spawn(process.env.PYTHON||'python',['-u','-c',`
from pyftpdlib.authorizers import DummyAuthorizer
from pyftpdlib.handlers import FTPHandler
from pyftpdlib.servers import FTPServer
import sys
auth=DummyAuthorizer()
auth.add_user("fixture","temporary",sys.argv[1],perm="elradfmwMT")
FTPHandler.authorizer=auth
server=FTPServer(("127.0.0.1",0),FTPHandler)
print(server.socket.getsockname()[1])
server.serve_forever()
`,root],{stdio:['ignore','pipe','inherit']})
  t.after(()=>proc.kill())
  const [port]=await Promise.race([once(createInterface({input:proc.stdout}),'line'),once(proc,'exit').then(()=>{throw Error('FTP fixture failed')})])
  const ftp=await connect({host:'127.0.0.1',port:Number(port),user:'fixture',password:'temporary',secure:false})
  try{
    const file=(await list(a)).find(e=>!e.dir)
    await copy(a,ftp,file)
    await assert.rejects(copy(a,ftp,file))
    assert.equal((await preview(ftp,file)).toString(),'hello')
    await rename(ftp,file,'new.txt')
    const [e]=await list(ftp)
    await copy(ftp,b,e)
    assert.equal(await fs.readFile(path.join(b.dir,'new.txt'),'utf8'),'hello')
    await remove(ftp,e)
    assert.equal((await list(ftp)).length,0)
  }finally{ftp.client.close()}
})

test('failed copies remove partial files and preserve originals',async t=>{
  const [a,b]=await fixture(t)
  const [file]=await list(a)
  await assert.rejects(copy(a,b,{...file,size:99}),/size changed/)
  assert.equal((await list(b)).length,0)
  assert.equal((await preview(a,file)).toString(),'hello')
})
test('reject traversal in a ZIP directory record',async t=>{
  const [a,b]=await fixture(t)
  await pack(a,b,await list(a),'bad.zip')
  const file=path.join(b.dir,'bad.zip')
  const bytes=await fs.readFile(file)
  for(let i=bytes.indexOf('hello.txt');i>=0;i=bytes.indexOf('hello.txt'))bytes.write('../escape',i)
  await fs.writeFile(file,bytes)
  await assert.rejects(archive(file))
})

import {wrapLine} from './wrap.js'
test('wrap by display cells, preserving the source and classic substitutions',()=>{
  assert.deepEqual(wrapLine('az界x',3),['az','界x'])
  assert.deepEqual(wrapLine('az界x',3,'cp437'),['az?','x'])
  assert.deepEqual(wrapLine('e\u0301B',1,'cp437'),['é','B'])
  assert.deepEqual(wrapLine('\x1b\u202e',8),['??'])
})

import {Screen} from './vendor/src/term/screen.js'
test('Commander preview reflows only on width, encoding and text or hex mode changes',async t=>{
  const text='界'.repeat(21000),data=Buffer.from(text)
  const [a,b]=await fixture(t)
  await fs.writeFile(path.join(a.dir,'hello.txt'),data)
  const segment=Intl.Segmenter.prototype.segment
  let layouts=0
  t.mock.method(Intl.Segmenter.prototype,'segment',function(value){
    if(value===text)layouts++
    return segment.call(this,value)
  })
  const ui={screen:new Screen(80,25),cols:80,rows:25,capabilities:{encoding:'utf8'},flush(){}}
  const keys=['down','enter','pagedown','down','resize','refresh','h','h','escape','q']
  const counts=[]
  ui.services={left:a.dir,right:b.dir}
  ui.key=()=>{
    const name=keys.shift()||'q'
    counts.push(layouts)
    if(name==='resize'){ui.cols=60;ui.screen=new Screen(60,25)}
    if(name==='refresh')ui.capabilities.encoding='cp437'
    return name.length===1?{name:'char',ch:name}:{name}
  }
  await commander(ui)
  assert.deepEqual(counts,[0,0,1,1,1,2,3,3,4,4])
})

async function operate(t,steps,{pointer=false,width=40,height=10,file='z.bin'}={}){
  const [a,b]=await fixture(t)
  await fs.writeFile(path.join(a.dir,file),Buffer.from('0123456789'))
  const screen=new Screen(width,height)
  let revision,closed=false
  const read=()=>{
    const rows=Array.from({length:screen.rows},(_,y)=>screen.ch.slice(screen.cols*y,screen.cols*(y+1)).join(''))
    const next=steps.shift()
    assert.ok(next,rows.join('\n'))
    if(typeof next==='function')return next(rows,screen,revision)
    if(typeof next!=='string')return next
    return {key:next.length===1?{name:'char',ch:next}:{name:next}}
  }
  await commander({services:{left:a.dir,right:b.dir},screen,get rows(){return screen.rows},get cols(){return screen.cols},
    capabilities:{encoding:'cp437',pointer},flush(){},key:()=>read().key,
    openPointer:()=>({read,flush(r){revision=r},close(){closed=true}})})
  assert.equal(closed,pointer)
  assert.equal(steps.length,0)
  return b
}
test('40-column commands, sorting and resize retain selection and marks on each side',async t=>{
  const b=await operate(t,['down',' ','s',
    rows=>{
      assert.match(rows[0],/LEFT  S:Size -/)
      assert.match(rows[2],/Target .*right/)
      assert.match(rows[4],/z.bin/)
      assert.match(rows[5],/\* +hello.txt/)
      return {key:{name:'tab'}}
    },(rows,screen)=>{
      assert.match(rows[0],/RIGHT  S:Name/)
      assert.match(rows[2],/Target .*left/)
      screen.resize(80,14)
      return {key:{name:'resize'}}
    },rows=>{
      assert.match(rows[1],/left.*right/)
      return {key:{name:'tab'}}
    },'v','s','f5','q'])
  assert.deepEqual((await list(b)).map(e=>e.name),['hello.txt'])
})
test('compact footer ignores wheel, stale clicks and resize races before copying',async t=>{
  const hit=(col,row=9)=>({action:'press',button:0,col,row})
  const b=await operate(t,['down',{...hit(18),action:'wheel',deltaRows:1},
    (rows,screen,revision)=>({...hit(18),revision:revision-1}),
    (rows,screen)=>{screen.resize(80,16);return hit(33,15)},
    (rows,screen)=>{
      assert.match(rows[13],/0 marked .*0 items/)
      screen.resize(40,10)
      return {key:{name:'resize'}}
    },
    rows=>hit(rows[9].indexOf('Copy')),
    rows=>hit(rows[9].indexOf('Swap')),
    rows=>{
      assert.match(rows[0],/RIGHT/)
      assert.match(rows[4],/hello.txt/)
      return hit(rows[9].indexOf('Quit'))
    }],{pointer:true})
  assert.deepEqual((await list(b)).map(e=>e.name),['hello.txt'])
})
test('long filenames never hide the action or filename suffix on narrow confirmations',async t=>{
  const file='zebra-'+('notes-'.repeat(10))+'123.bin'
  const b=await operate(t,['end','f6','Y','E','S',(rows,screen)=>{
    assert.match(rows.at(-1),/^Move zebra-.*~123\.bin\? Type YES > YES_/)
    screen.resize(100,14)
    return {key:{name:'resize'}}
  },(rows,screen)=>{
    assert.ok(rows.at(-1).includes('Move '+file+'? Type YES > YES_'))
    screen.resize(40,10)
    return {key:{name:'escape'}}
  },'f8','Y','E','S',rows=>{
    assert.match(rows.at(-1),/^Delete zebra-.*~123\.bin\? Type YES > YES_/)
    return {key:{name:'escape'}}
  },'q'],{file})
  assert.equal((await list(b)).length,0)
})
test('narrow hex preview exposes every byte and destructive prompts pause when too small',async t=>{
  const b=await operate(t,['down','down','f3','h',rows=>{
    assert.match(rows[1],/30 31 32 33 +0123/)
    assert.match(rows[3],/38 39 +89/)
    return {key:{name:'escape'}}
  },'f6','Y','E','S',(rows,screen)=>{
    screen.resize(35,8)
    return {key:{name:'resize'}}
  },'enter',(rows,screen)=>{
    assert.match(rows[0],/Resize/)
    screen.resize(40,10)
    return {key:{name:'resize'}}
  },'escape','q'])
  assert.equal((await list(b)).length,0)
})

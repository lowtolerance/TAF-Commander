import './check-host.mjs'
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

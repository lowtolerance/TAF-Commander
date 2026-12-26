import * as fs from 'node:fs/promises'
import {createReadStream} from 'node:fs'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {pipeline} from 'node:stream/promises'
import {Writable} from 'node:stream'
import {crc32} from 'node:zlib'
import {Client} from 'basic-ftp'
import yauzl from 'yauzl'
import yazl from 'yazl'

export function leaf(name){
  if(!name||/[\\/:\x00-\x1f\x7f]/.test(name)||/[. ]$/.test(name)||
    /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name))throw Error('Unsupported file name')
  return name
}
const child=(base,n)=>path.join(base,leaf(n))
export const local=dir=>({kind:'disk',dir:path.resolve(dir)})
export async function connect({host,port=21,user,password,secure=true}){
  if(!host||!Number.isInteger(port)||port<1||port>65535)throw Error('Invalid server or port')
  const client=new Client(15000)
  try{
    await client.access({host,port,user,password,secure})
    return {kind:'ftp',client,host,secure,dir:await client.pwd()}
  }catch{client.close();throw Error('Connection failed. Check host, TLS and login.')}
}
const remote=(p,n)=>path.posix.join(p.dir,leaf(n))
export async function archive(file){
  const zip=await yauzl.openPromise(file,{autoClose:false,strictFileNames:true})
  const dirs=new Map([['',new Map()]])
  try{
    let total=0,count=0
    for await(const e of zip.eachEntry()){
      if(++count>10000||(total+=e.uncompressedSize)>512*1024*1024)throw Error('ZIP exceeds safety limits')
      if(e.isEncrypted()||((e.externalFileAttributes>>>16)&0xf000)===0xa000)throw Error('Encrypted or linked ZIP entry')
      const parts=e.fileName.replace(/\/$/,'').split('/').map(leaf)
      if(parts.length>64)throw Error('ZIP too deep')
      let dir=''
      for(const [i,name] of parts.entries()){
        const folder=i<parts.length-1||e.fileName.endsWith('/')
        const siblings=dirs.get(dir),prior=siblings.get(name)
        if(prior&&(!folder||!prior.dir))throw Error('Duplicate ZIP path')
        siblings.set(name,{name,dir:folder,size:e.uncompressedSize,entry:e})
        dir+=name+'/'
        if(folder&&!dirs.has(dir))dirs.set(dir,new Map())
      }
    }
    return {kind:'zip',dir:'',file,zip,dirs}
  }catch(e){zip.close();throw e}
}
export async function list(p){
  if(p.kind==='zip')return [...p.dirs.get(p.dir).values()]
  if(p.kind==='ftp')return (await p.client.list(p.dir)).filter(f=>!f.isSymbolicLink&&f.name!=='.'&&f.name!=='..').map(f=>({name:f.name,dir:f.isDirectory,size:f.size}))
  const rows=[]
  for(const e of await fs.readdir(p.dir,{withFileTypes:true})){
    if(!e.isFile()&&!e.isDirectory())continue
    const size=e.isFile()?(await fs.lstat(path.join(p.dir,e.name)).catch(()=>({size:0}))).size:0
    rows.push({name:e.name,dir:e.isDirectory(),size})
  }
  return rows
}
export function sub(p,name){
  return {...p,dir:p.kind==='disk'?child(p.dir,name):p.kind==='ftp'?remote(p,name):p.dir+leaf(name)+'/'}
}
export async function mkdir(p,name){
  if(p.kind==='disk')return fs.mkdir(child(p.dir,name))
  if(p.kind==='ftp')return p.client.send('MKD '+remote(p,name))
  throw Error('ZIP is read-only')
}
export async function remove(p,e){
  if(p.kind==='ftp')return p.client.send((e.dir?'RMD ':'DELE ')+remote(p,e.name))
  if(p.kind!=='disk')throw Error('ZIP is read-only')
  await (e.dir?fs.rmdir:fs.unlink)(child(p.dir,e.name))
}
async function vacant(p,name){
  leaf(name)
  if(p.kind==='zip')throw Error('ZIP is read-only')
  if(p.kind==='ftp'){
    if((await list(p)).some(e=>e.name.toLowerCase()===name.toLowerCase()))throw Error('Destination exists')
  }else{
    try{await fs.lstat(child(p.dir,name))}catch(e){if(e.code==='ENOENT')return;throw e}
    throw Error('Destination exists')
  }
}
export async function rename(p,e,name){
  await vacant(p,name)
  if(p.kind==='ftp')return p.client.rename(remote(p,e.name),remote(p,name))
  await fs.rename(child(p.dir,e.name),child(p.dir,name))
}
async function stream(p,e){
  if(p.kind==='zip')return p.zip.openReadStreamPromise(e.entry)
  const file=child(p.dir,e.name)
  if(!(await fs.lstat(file)).isFile())throw Error('Expected regular file')
  return createReadStream(file)
}
export async function preview(p,e){
  const limit=65536
  const chunks=[]
  if(p.kind==='ftp'){
    if(e.size>limit)throw Error('Remote preview limit 64 KiB. Copy locally first.')
    let size=0
    await p.client.downloadTo(new Writable({write(chunk,enc,cb){
      if((size+=chunk.length)>limit)return cb(Error('Preview limit'))
      chunks.push(chunk);cb()
    }}),remote(p,e.name))
  }else{
    let left=limit
    for await(const data of await stream(p,e)){
      chunks.push(data.subarray(0,left));left-=data.length
      if(left<=0)break
    }
  }
  return Buffer.concat(chunks)
}
export async function copy(src,dst,e,depth=0){
  if(depth>64)throw Error('Folder nesting exceeds 64 levels')
  await vacant(dst,e.name)
  if(src.kind==='ftp'&&dst.kind==='ftp')throw Error('Use a local pane for FTP transfers')
  if(e.dir){
    const from=sub(src,e.name),to=sub(dst,e.name)
    if(src.kind==='disk'&&dst.kind==='disk'){
      const rel=path.relative(await fs.realpath(from.dir),await fs.realpath(dst.dir))
      if(!rel||(!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel)))throw Error('Cannot copy into itself')
    }
    await mkdir(dst,e.name)
    for(const item of await list(from))await copy(from,to,item,depth+1)
    return
  }
  if(dst.kind==='ftp'){
    const temp=remote(dst,'.upload-'+randomUUID())
    try{
      await dst.client.uploadFrom(await stream(src,e),temp)
      if(await dst.client.size(temp)!==e.size)throw Error('Incomplete FTP upload')
      await vacant(dst,e.name)
      await dst.client.rename(temp,remote(dst,e.name))
    }catch(err){await dst.client.remove(temp).catch(()=>{});throw err}
    return
  }
  const file=child(dst.dir,e.name)
  const handle=await fs.open(file,'wx')
  try{
    const input=src.kind==='ftp'?null:await stream(src,e)
    const out=handle.createWriteStream()
    if(src.kind==='ftp')await src.client.downloadTo(out,remote(src,e.name))
    else{
      let crc=0
      if(src.kind==='zip')input.on('data',buf=>{crc=crc32(buf,crc)})
      await pipeline(input,out)
      if(src.kind==='zip'&&crc!==e.entry.crc32)throw Error('ZIP checksum mismatch')
    }
    await handle.close()
    if((await fs.stat(file)).size!==e.size)throw Error('File size changed during copy')
  }catch(err){await handle.close();await fs.unlink(file).catch(()=>{});throw err}
}
export async function pack(src,dst,items,name){
  if(src.kind!=='disk'||dst.kind!=='disk')throw Error('Create ZIPs between local panes')
  const file=child(dst.dir,name)
  const zip=new yazl.ZipFile()
  async function add(p,entries,prefix){
    for(const e of entries){
      const key=prefix+leaf(e.name)
      if(e.dir){zip.addEmptyDirectory(key+'/');await add(sub(p,e.name),await list(sub(p,e.name)),key+'/')}
      else zip.addFile(child(p.dir,e.name),key)
    }
  }
  zip.on('error',e=>zip.outputStream.destroy(e))
  const handle=await fs.open(file,'wx')
  const done=pipeline(zip.outputStream,handle.createWriteStream())
  done.catch(()=>{})
  try{
    const target=await fs.realpath(file)
    for(const e of items)if(e.dir&&target.startsWith(await fs.realpath(child(src.dir,e.name))+path.sep))throw Error('ZIP cannot contain itself')
    await add(src,items,'')
    zip.end();await done
  }catch(err){zip.outputStream.destroy();await done.catch(()=>{});await fs.unlink(file).catch(()=>{});throw err}
}

import {stat,realpath} from 'node:fs/promises';
import {isAbsolute,posix,win32} from 'node:path';
import {homedir} from 'node:os';
import type {Tool} from './catalog.ts';
export const MAX_LOCAL_UPLOAD_BYTES=50*1024*1024;
export function expandLocalUploadPath(source:string,home=homedir(),platform=process.platform){
 if(!/^~[\\/]/.test(source))return source;
 const p=platform==='win32'?win32:posix;
 return p.join(home,...source.slice(2).split(/[\\/]/));
}
export function allowedUploadPath(real:string,home=homedir(),platform=process.platform){
 const p=platform==='win32'?win32:posix;
 const relative=p.relative(p.resolve(home),p.resolve(real));
 if(!relative||relative==='..'||relative.startsWith('..'+p.sep)||p.isAbsolute(relative))return false;
 const parts=relative.split(/[\\/]/);
 return parts.length>=2&&new Set(['Desktop','Documents','Downloads','Pictures','Movies','Videos','Music']).has(parts[0])&&parts.every(part=>part.length>0&&!part.startsWith('.'));
}
function dereference(root:any,value:any){
 let current=value;
 for(let depth=0;current?.$ref&&depth<8;depth++){
  if(typeof current.$ref!=='string'||!current.$ref.startsWith('#/'))throw new Error('Upload schema has an unsupported file reference. No upload attempted.');
  const resolved=current.$ref.slice(2).split('/').reduce((v:any,key:string)=>v?.[key.replace(/~1/g,'/').replace(/~0/g,'~')],root);
  if(!resolved)throw new Error('Upload schema file reference could not be resolved. No upload attempted.');
  const {$ref,...rest}=current;current={...resolved,...rest};
 }
 return current;
}
export function uploadField(schema:any){
 if(!schema?.properties)throw new Error('Upload input schema is unavailable. No upload attempted.');
 const candidates=Object.entries(schema.properties).filter(([key,value])=>{
  const p=dereference(schema,value);
  return p?.file_uploadable===true||(['content','file','file_to_upload'].includes(key)&&p?.type==='object'&&p.properties?.name&&p.properties?.mimetype&&p.properties?.s3key);
 });
 if(candidates.length!==1)throw new Error(`Upload schema must declare exactly one staged-file input; found ${candidates.length}. No Dropbox upload attempted.`);
 const [field,value]=candidates[0],property=dereference(schema,value);
 if(property.type&&property.type!=='object')throw new Error('Upload file input is not a staged-file descriptor. No Dropbox upload attempted.');
 return field;
}
async function interruptible<T>(operation:Promise<T>,signal:AbortSignal):Promise<T>{
 return new Promise((resolve,reject)=>{
  const abort=()=>reject(signal.reason||new Error('Upload staging cancelled'));
  signal.addEventListener('abort',abort,{once:true});
  operation.then(value=>{signal.removeEventListener('abort',abort);resolve(value);},error=>{signal.removeEventListener('abort',abort);reject(error);});
  if(signal.aborted)abort();
 });
}
export async function stageLocalFile(tool:Tool,source:unknown,c:any,signal:AbortSignal,notify:(message:string)=>Promise<void>){
 signal.throwIfAborted();
 if(typeof source!=='string'||!source||/^[\["']|[\]"']$/.test(source))throw new Error('Choose a local file path without surrounding brackets or quotes. No Dropbox upload attempted.');
 const expanded=expandLocalUploadPath(source);
 if(!isAbsolute(expanded))throw new Error('Choose a full local file path or start it with ~/ for your home folder. No Dropbox upload attempted.');
 let path:string,info;
 try{path=await realpath(expanded);}catch{throw new Error('The selected local file is unavailable. Check its path and save it before uploading.');}
 if(!allowedUploadPath(path))throw new Error('Local uploads are allowed only from Desktop, Documents, Downloads, Pictures, Movies, Videos, or Music in your home folder. Move the file there and try again.');
 try{info=await stat(path);}catch{throw new Error('The selected local file is unavailable. Check its full path and save it before uploading.');}
 if(!info.isFile())throw new Error('Select a local file, not a folder.');
 if(info.size>MAX_LOCAL_UPLOAD_BYTES)throw new Error('This integration supports local uploads up to 50 MiB. Choose a smaller file.');
 if(typeof c.files?.upload!=='function')throw new Error('The Composio file-staging API is unavailable. Reload the integration.');
 signal.throwIfAborted();await notify('Staging the selected file with Composio');
 const descriptor:any=await interruptible(c.files.upload({file:path,toolSlug:tool.slug,toolkitSlug:'dropbox'}),signal);
 signal.throwIfAborted();
 if(!descriptor||!['name','mimetype','s3key'].every(key=>typeof descriptor[key]==='string'&&descriptor[key].length>0))throw new Error('Composio did not return a complete staged-file descriptor. No Dropbox upload attempted.');
 return {name:descriptor.name,mimetype:descriptor.mimetype,s3key:descriptor.s3key};
}

const source=document.getElementById('source'), video=document.getElementById('video'), status=document.getElementById('status');
const ctx=source.getContext('2d');let consume, stopped=false, count=0;
video.srcObject=CanvasFallback.createCanvasVideoStream(cb=>consume=cb);video.play().catch(()=>{});
window.addEventListener('pagehide',()=>{stopped=true;consume(null);},{once:true});
async function run(){try{while(!stopped){
 const response=await fetch('frame',{cache:'no-store'});if(!response.ok)throw Error('native transport');
 const w=Number(response.headers.get('X-Width')),h=Number(response.headers.get('X-Height'));
 const pixels=new Uint8Array(await response.arrayBuffer());
 if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||w<=0||h<=0||w>8192||h>8192||pixels.length!==w*h*4||pixels.length>16777216)throw Error('frame bounds');
 source.width=w;source.height=h;ctx.putImageData(new ImageData(new Uint8ClampedArray(pixels.buffer),w,h),0,0);
 consume(new VideoFrame(pixels,{format:'RGBA',codedWidth:w,codedHeight:h,timestamp:Math.round(performance.now()*1000)}));
 count++;status.textContent='Получено кадров из C++: '+count+'; видео: '+video.videoWidth+'×'+video.videoHeight;
 if(count%5===0&&video.readyState>=2){const c=document.createElement('canvas');c.width=32;c.height=18;const x=c.getContext('2d');x.drawImage(video,0,0,32,18);const p=x.getImageData(0,0,32,18).data;let nonBlack=false;for(let i=0;i<p.length;i+=4)if(p[i]+p[i+1]+p[i+2]>30)nonBlack=true;document.title='Native frames: '+count+'; '+video.videoWidth+'×'+video.videoHeight+'; nonblack='+nonBlack;}
 await new Promise(resolve=>setTimeout(resolve,50));
 }}catch(error){status.textContent='Ошибка: '+error.message;consume(null);}}
run();
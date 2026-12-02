"use strict";
const BeChatStickers=(()=>{
  const instances=new Map(), ready=new Map();
  let library;
  function loadPlayer() {
    if(!library)library=new Promise((resolve,reject)=>{
      const source=document.createElement("script");
      source.src="/assets/lottie-light-canvas.js";
      source.onload=()=>resolve(window.lottie);
      source.onerror=()=>{library=null;source.remove();reject(Error("Нет проигрывателя"));};
      document.head.append(source);
    });
    return library;
  }
  async function load(id) {
    const blob=await attachmentBlob({id});
    if(blob.size>1024*1024 || typeof DecompressionStream==="undefined")throw Error("Формат стикера");
    const reader=blob.stream().pipeThrough(new DecompressionStream("gzip")).getReader();
    const parts=[];
    let loaded=0;
    for(let chunk=await reader.read();!chunk.done;chunk=await reader.read()){
      loaded+=chunk.value.byteLength;
      if(loaded>2*1024*1024){await reader.cancel();throw Error("Стикер слишком большой");}
      parts.push(chunk.value);
    }
    const data=JSON.parse(await new Blob(parts).text());
    if(!Array.isArray(data.layers) || data.layers.length>180 || !(data.w>0 && data.w<=1024 && data.h>0 && data.h<=1024) ||
      !(data.fr>=1 && data.fr<=120) || !(data.op>data.ip && data.op-data.ip<=data.fr*15) ||
      (data.assets||[]).some(a=>a.p || a.u || (a.layers?.length||0)>180) || data.fonts?.list?.length)
      throw Error("Стикер использует неподдерживаемые ресурсы");
    return data;
  }
  const observer=new IntersectionObserver(entries=>{
    for(const entry of entries){
      const element=entry.target, id=element.dataset.sticker;
      if(!entry.isIntersecting){instances.get(element)?.pause();continue;}
      if(instances.has(element)){if(motion&&!reducedMotion.matches)instances.get(element).play();continue;}
      if(!ready.has(id)){
        ready.set(id,load(id).catch(error=>{ready.delete(id);throw error;}));
        if(ready.size>50)ready.delete(ready.keys().next().value);
      }
      Promise.all([loadPlayer(),ready.get(id)]).then(([player,data])=>{
        if(element.isConnected && !instances.has(element)){
          const animate=motion&&!reducedMotion.matches;
          instances.set(element,player.loadAnimation({container:element,renderer:"canvas",animationData:structuredClone(data),loop:animate,autoplay:animate}));
        }
      }).catch(()=>{if(element.isConnected)element.textContent="Стикер · скачать оригинал";});
    }
  });
  const watched=new WeakSet();
  function mount(){
    for(const [element,instance] of instances)if(!element.isConnected){observer.unobserve(element);instance.destroy();instances.delete(element);}
    for(const element of document.querySelectorAll("[data-sticker]"))if(!watched.has(element)){watched.add(element);observer.observe(element);}
  }
  return {mount};
})();

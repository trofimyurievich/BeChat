(function (root) {
  "use strict";
  const styles=["bold","italic","underline","strike","link","mono"];
  const supported={
    Telegram:styles, MAX:styles,
    WhatsApp:["bold","italic","strike","mono"],
  };
  const delimiters={bold:"*",italic:"_",strike:"~",mono:"```"};
  const boundary=(s,index)=>index<=0 || index>=s.length || !(/[\uD800-\uDBFF]/.test(s[index-1]) && /[\uDC00-\uDFFF]/.test(s[index]));
  const domain=String.raw`(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,62}[\p{L}\p{N}])?\.)+(?:[\p{L}]{2,63}|xn--[a-z0-9-]{2,59})`;
  const bare=new RegExp("^"+domain+"(?::[0-9]{1,5})?(?:[/?#].*)?$","iu");
  function link(value) {
    const raw=String(value??"").trim();
    if(!raw || raw.length>2048 || /[\u0000-\u0020\u007f\\]/.test(raw)) return "";
    if(!/^https?:\/\//i.test(raw) && !bare.test(raw))return "";
    try {
      const url=new URL(/^https?:\/\//i.test(raw)?raw:"https://"+raw);
      return url.hostname && !url.username && !url.password ? url.href : "";
    } catch {return "";}
  }
  function formats(text, ranges, channel, keepNested=false) {
    if (!Array.isArray(ranges)) return [];
    const available=channel?supported[channel]||[]:styles;
    const clean=[];
    for (const range of ranges.slice(0,128)) {
      if (!range || !available.includes(range.type)) continue;
      const {start,end,type}=range;
      if(!Number.isInteger(start)||!Number.isInteger(end)||start<0||end>text.length||start>=end||
          !boundary(text,start)||!boundary(text,end))continue;
      const href=type==="link"?link(range.url):"";
      if(type==="link"&&!href)continue;
      clean.push({start,end,type,...(href?{url:href}:{})});
    }
    if(keepNested)return clean;
    const used=clean.filter(r=>r.type==="link"||r.type==="mono");
    const atomic=clean.flatMap(range=>{
      if(range.type==="link"||range.type==="mono")
        return used.find(r=>r.start<range.end && range.start<r.end)===range?[range]:[];
      const cuts=[range.start,...new Set(used.flatMap(r=>[r.start,r.end]).filter(p=>range.start<p&&p<range.end)),range.end].sort((a,b)=>a-b);
      return cuts.slice(1).map((end,i)=>({...range,start:cuts[i],end})).filter(span=>!used.some(r=>r.type==="mono" && span.start<r.end&&r.start<span.end));
    });
    const ordered=atomic.sort((a,b)=>a.start-b.start||b.end-a.end||styles.indexOf(a.type)-styles.indexOf(b.type));
    const result=[];
    for(const range of ordered) {
      const inside=result.filter(previous=>previous.start<=range.start && range.start<previous.end && previous.end<range.end)
        .map(previous=>previous.end).sort((a,b)=>a-b);
      let start=range.start;
      for (const end of [...new Set(inside),range.end]) {
        if(end<=start)continue;
        if(!result.some(r=>r.type===range.type && r.start===start && r.end===end))
          result.push({...range,start,end});
        start=end;
      }
    }
    return result;
  }
  function whatsApp(text, ranges) {
    const parts=Array.from({length:text.length+1},()=>({open:[],close:[]}));
    for (const r of formats(text,ranges,"WhatsApp")) {
      parts[r.start].open.push(r);
      parts[r.end].close.push(r);
    }
    return parts.map((p,index)=>p.close.sort((a,b)=>b.start-a.start || styles.indexOf(b.type)-styles.indexOf(a.type)).map(r=>delimiters[r.type]).join("")+
      p.open.sort((a,b)=>b.end-a.end || styles.indexOf(a.type)-styles.indexOf(b.type)).map(r=>delimiters[r.type]).join("")+(text[index]||"")).join("");
  }
  function whatsappIncoming(text) {
    const frames=[];
    const pattern=/(?<![\p{L}\p{N}])(```|[*_~])(?=\S)([^\n]*?\S)\1(?![\p{L}\p{N}])/gu;
    let output="", cursor=0;
    for (const found of text.matchAll(pattern)) {
      output+=text.slice(cursor,found.index);
      const start=output.length;
      output+=found[2];
      frames.push({start,end:output.length,type:Object.keys(delimiters).find(key=>delimiters[key]===found[1])});
      cursor=found.index+found[0].length;
    }
    return {text:output+text.slice(cursor),formats:frames};
  }
  const linkPattern=new RegExp(String.raw`(?<![\p{L}\p{N}@./_-])(?:https?:\/\/[^\s<>"'«»]+|`+domain+String.raw`(?::\d{1,5})?(?:[/?#][^\s<>"'«»]*)?)(?![\p{L}\p{N}@_-])`,"giu");
  const clock=String.raw`(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?`;
  const day=String.raw`(?:0?[1-9]|[12]\d|3[01])`;
  const month=String.raw`(?:0?[1-9]|1[0-2])`;
  const namedMonth=String.raw`(?:января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря)`;
  const relative=String.raw`(?:позавчера|вчера|сегодня|завтра|послезавтра|(?:в|во)\s+(?:(?:этот|эту|следующий|следующую)\s+)?(?:понедельник|вторник|среду|четверг|пятницу|субботу|воскресенье))`;
  const datePattern=new RegExp(String.raw`(?<![\p{L}\p{N}.])(?:${relative}|\d{4}-${month}-${day}|${day}\.\s*${month}(?:\.\d{2,4})?|${day}\s+${namedMonth}(?:\s+\d{4})?)(?:\s+(?:в\s+)?${clock})?(?![\p{L}\p{N}]|\.\d)|(?<![\p{L}\p{N}:])${clock}(?![\p{L}\p{N}:])`,"giu");
  function annotate(text, ranges=[]) {
    const explicit=formats(text,ranges,null,true);
    const signals=explicit.filter(r=>r.type==="link").map(r=>({...r,custom:true}));
    const free=(start,end)=>![...signals,...explicit.filter(r=>r.type==="mono")].some(r=>r.start<end&&start<r.end);
    for (const match of text.matchAll(linkPattern)) {
      let name=match[0].replace(/[,.!?;:]+$/,"");
      while(name.endsWith(")") && name.split(")").length>name.split("(").length)name=name.slice(0,-1);
      // Bare Cyrillic abbreviations ("доп.проф") are not web addresses.
      if(!/^https?:\/\//i.test(name) && !/\.(?:[a-z]{2,63}|xn--[a-z0-9-]+|рф|рус|москва|онлайн|сайт|дети|бел|укр|қаз)(?=[:/?#]|$)/i.test(name))continue;
      const end=match.index+name.length, url=link(name);
      if(url && free(match.index,end)) signals.push({type:"link",start:match.index,end,url});
    }
    for (const match of text.matchAll(datePattern)) {
      const end=match.index+match[0].length;
      if(free(match.index,end)) signals.push({type:"date",start:match.index,end});
    }
    return {spans:explicit.filter(r=>r.type!=="link"),signals:signals.sort((a,b)=>a.start-b.start)};
  }
  function edited(before,after,ranges) {
    if(before===after)return ranges;
    let start=0, suffix=0;
    while(start<before.length&&start<after.length&&before[start]===after[start])start++;
    while(suffix<before.length-start&&suffix<after.length-start&&before[before.length-1-suffix]===after[after.length-1-suffix])suffix++;
    const from=before.length-suffix, to=after.length-suffix, delta=to-from;
    return ranges.map(r=>({...r,
      start:r.start<start?r.start:r.start>=from?r.start+delta:start,
      end:r.end<=start?r.end:r.end>=from?r.end+delta:to,
    })).filter(r=>r.end>r.start);
  }
  function content(items) {
    if(!Array.isArray(items))return [];
    const kinds=["call","contact","location","poll","dice","invoice","link","reaction","event","choice","unavailable"];
    return items.slice(0,40).filter(item=>item&&kinds.includes(item.kind)).map(item=>{
      const {kind}=item, title=String(item.title||"").slice(0,360),detail=String(item.detail||"").slice(0,2000);
      const url=link(item.url);
      const latitude=typeof item.latitude==="number"?item.latitude:NaN;
      const longitude=typeof item.longitude==="number"?item.longitude:NaN;
      const options=Array.isArray(item.options) ? item.options.slice(0,40).filter(option=>typeof option?.text==="string").map(option=>({
        text:option.text.slice(0,360),
        ...(Number.isSafeInteger(option.votes) && option.votes>=0 ? {votes:option.votes}:{}),
      })) : [];
      return {kind,title,detail,...(url?{url}:{}),
        ...(Math.abs(latitude)<=90 && Math.abs(longitude)<=180 ? {latitude,longitude}:{}),
        ...(options.length?{options}:{}),
        ...(kind==="call" && item.durationUnit==="seconds"?{durationUnit:"seconds"}:{}),
        ...(Number.isFinite(item.duration)&&item.duration>0?{duration:Math.min(86400,item.duration)}:{})};
    });
  }
  const api={styles,supported,link,formats,whatsApp,whatsappIncoming,annotate,edited,content};
  if(typeof module!=="undefined"&&module.exports)module.exports=api;
  else root.BeChatText=api;
})(globalThis);

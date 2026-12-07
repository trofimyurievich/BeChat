import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

function rgb(hex) {
  return hex.match(/[0-9a-f]{2}/gi).map(channel=>parseInt(channel,16));
}
function mix(first,second,weight) {
  return first.map((channel,index)=>channel*(1-weight)+second[index]*weight);
}
function luminance(color) {
  return color.map(channel=>channel/255)
    .map(channel=>channel<=0.04045 ? channel/12.92 : ((channel+0.055)/1.055)**2.4)
    .reduce((sum,channel,index)=>sum+channel*[0.2126,0.7152,0.0722][index],0);
}
function contrast(first,second) {
  const values = [luminance(first)+0.05,luminance(second)+0.05].sort((a,b)=>a-b);
  return values[1]/values[0];
}

test("all BeChat theme gradients and controls keep readable text",()=>{
  const source=readFileSync(new URL("../dist/theme.js",import.meta.url),"utf8");
  const {themes,palette}=vm.runInNewContext(source+";({themes,palette})",{
    document:{documentElement:{dataset:{},style:{setProperty(){}}},querySelector:()=>({})},
    window:{},
  });
  assert.equal(themes.length,18);
  const gradients=new Set();
  for (const theme of themes) {
    const variables=palette(theme);
    const gradient=variables["--chat-out"];
    assert.ok(gradient.includes(theme.from) && gradient.includes(theme.to));
    gradients.add(gradient);
    for(let i=0;i<=20;i++){
      const background=mix(rgb(theme.from),rgb(theme.to),i/20);
      for (const key of ["--chat-out-ink","--chat-out-muted"]) {
        const ratio=contrast(rgb(variables[key]),background);
        assert.ok(ratio>=4.5,`${theme.id} ${key}: ${ratio.toFixed(2)}`);
      }
    }
    const surface=mix(rgb(theme.dark?"#121621":"#ffffff"),rgb(theme.base),.4);
    const backgrounds=[surface,...[.07,.11,.16].map(weight=>mix(surface,rgb(theme.from),weight))];
    for(const background of backgrounds){
      assert.ok(contrast(rgb(theme.accent),background)>=4.5,theme.id+" accent");
      assert.ok(contrast(rgb(theme.ink),background)>=4.5,theme.id+" text");
    }
    const accentBackground=mix(surface,rgb(theme.accent),.9);
    assert.ok(contrast(rgb(theme.dark?"#101528":"#ffffff"),accentBackground)>=4.5,theme.id+" action");
  }
  assert.equal(gradients.size,18);
});

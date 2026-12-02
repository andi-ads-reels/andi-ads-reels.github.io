// MixPlayer: plays segments from Linearity (LM) scenes and skill templates (Flow shots) on one 16:9 stage.
class MixPlayer{
  constructor(host,cfg){this.host=host;this.cfg=cfg;this.segs=[];this.pool={};this.t=0;this.playing=false;this.ready=this._init()}
  async _init(){
    const h=this.host;h.innerHTML='';h.style.position='relative';h.style.overflow='hidden';h.style.background=this.cfg.ink||'#0B1B4D';h.style.aspectRatio='16/9';
    this.stage=document.createElement('div');this.stage.style.cssText='position:absolute;inset:0';h.appendChild(this.stage);
    const fl=await import('../templates/engine/flow.js');this.Flow=fl.Flow;this.loadFonts=fl.loadFonts;
    this.flowScenes={};this.lmScenes={};
    let t=0;
    for(const s of this.cfg.segs){
      let dur;
      if(s.flow){if(!this.flowScenes[s.flow])this.flowScenes[s.flow]=await (await fetch('../templates/'+s.flow+'/scene.json')).json();
        const sh=this.flowScenes[s.flow].shots.find(x=>x.id===s.shot);dur=sh.duration/1000;s.shotObj=sh}
      else{if(!this.lmScenes[s.lm])this.lmScenes[s.lm]=await (await fetch('t/'+s.lm+'/scene.json')).json();
        const sc=this.lmScenes[s.lm].scenes[s.scene];dur=Math.min(sc.dur,s.max||5)}
      this.segs.push({...s,dur,t0:t});t+=dur}
    this.total=t;this.td=this.cfg.td||0.5;
  }
  async build(i){
    if(this.pool[i])return this.pool[i];
    const s=this.segs[i];const el=document.createElement('div');el.style.cssText='position:absolute;inset:0;overflow:hidden;display:none';this.stage.appendChild(el);
    let p;
    if(s.flow){const sc=JSON.parse(JSON.stringify(this.flowScenes[s.flow]));sc.shots=[s.shotObj];
      if(this.cfg.theme)sc.theme={...sc.theme,...this.cfg.theme};
      el.style.background='#000';const f=new this.Flow(el,sc,{mode:'preview',baseUrl:new URL('../templates/'+s.flow+'/',location.href).href});await f.ready();p={el,flow:f}}
    else{const d=this.lmScenes[s.lm];const sc=d.scenes[s.scene];const data={slug:d.slug,w:d.w,h:d.h,fps:d.fps,scenes:[sc],trans:[{t:'instant',dir:null,d:0,c:'l'},{t:'instant',dir:null,d:0,c:'l'}]};
      el.style.background=this.cfg.ink||'#0B1B4D';const bg=document.createElement('div');bg.style.cssText='position:absolute;inset:0';el.appendChild(bg);const inner=document.createElement('div');const ar=d.w/d.h;const wpct=Math.min(100,ar*100*9/16);
      inner.style.cssText=`position:absolute;top:0;bottom:0;left:50%;transform:translateX(-50%);width:${ar>=16/9?100:wpct}%;overflow:hidden;background:${sc.bg||'#fff'}`;el.appendChild(inner);
      const hh=document.createElement('div');hh.style.cssText='width:100%';inner.appendChild(hh);
      const lm=new LM(hh,data,'t/'+s.lm+'/');p={el,lm,inner,hh}}
    this.pool[i]=p;return p}
  async show(t){
    await this.ready;t=Math.max(0,Math.min(this.total-0.001,t));this.t=t;
    let i=this.segs.findIndex(s=>t<s.t0+s.dur);if(i<0)i=this.segs.length-1;
    const s=this.segs[i],lt=t-s.t0;
    const need=[i];const toEnd=s.t0+s.dur-t;if(toEnd<this.td&&i+1<this.segs.length)need.push(i+1);
    for(const k of Object.keys(this.pool))if(!need.includes(+k)){this.pool[k].el.remove();if(this.pool[k].flow)this.pool[k].flow.pause?.();delete this.pool[k]}
    for(const k of need){const p=await this.build(k);const sg=this.segs[k];const l=k===i?lt:0;
      if(p.flow)await p.flow.renderAt(l*1000);else p.lm.seek(l);
      p.el.style.display='block';p.el.style.zIndex=k===i?1:2;
      if(k===i){p.el.style.transform='none'}else{const u=1-toEnd/this.td;p.el.style.transform=`translateX(${(1-u)*100}%)`}}
    if(need.length>1){const a=this.pool[i];const u=1-toEnd/this.td;a.el.style.transform=`translateX(${-u*30}%)`}
  }
  seek(t){this.show(t)}
  play(){if(this.playing)return;this.playing=true;let last=performance.now();const step=async now=>{if(!this.playing)return;const dt=(now-last)/1000;last=now;let t=this.t+dt;if(t>=this.total)t=0;await this.show(t);this.raf=requestAnimationFrame(step)};this.raf=requestAnimationFrame(step)}
  pause(){this.playing=false;cancelAnimationFrame(this.raf)}
}

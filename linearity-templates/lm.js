/* Linearity-scene JSON player (SVG). Best-effort renderer for converted .move templates. */
(function(){
const NS='http://www.w3.org/2000/svg';
const mk=(n,a)=>{const e=document.createElementNS(NS,n);if(a)for(const k in a)e.setAttribute(k,a[k]);return e};
function bez(x1,y1,x2,y2){return function(t){if(t<=0)return 0;if(t>=1)return 1;let lo=0,hi=1,u=t;for(let i=0;i<24;i++){const x=3*(1-u)*(1-u)*u*x1+3*(1-u)*u*u*x2+u*u*u;if(Math.abs(x-t)<1e-5)break;if(x<t)lo=u;else hi=u;u=(lo+hi)/2}return 3*(1-u)*(1-u)*u*y1+3*(1-u)*u*u*y2+u*u*u}}
const EASE={io:bez(.42,0,.58,1),i:bez(.42,0,1,1),o:bez(0,0,.58,1),l:x=>x};
function ease(c,x){if(c==='s')return 0;if(Array.isArray(c)){return bez(c[0],c[1],c[2],c[3])(x)}return (EASE[c]||EASE.io)(x)}
function pc(s){const m=/rgba\((\d+),(\d+),(\d+),([\d.]+)\)/.exec(s);return m?[+m[1],+m[2],+m[3],+m[4]]:null}
function lerp(a,b,u,key){
  if(typeof a==='number'&&typeof b==='number')return a+(b-a)*u;
  if(typeof a==='boolean'||typeof b==='boolean')return u<1?a:b;
  if(typeof a==='string'&&typeof b==='string'){const x=pc(a),y=pc(b);if(x&&y){const c=x.map((v,i)=>v+(y[i]-v)*u);return 'rgba('+Math.round(c[0])+','+Math.round(c[1])+','+Math.round(c[2])+','+c[3].toFixed(3)+')'}return u<1?a:b}
  if(Array.isArray(a)&&Array.isArray(b)&&a.length===b.length){
    if(typeof a[0]==='number')return a.map((v,i)=>v+(b[i]-v)*u);
    // path: list of subpaths {c,n}
    return a.map((sp,i)=>{const o=b[i];if(!o||!sp.n||sp.n.length!==o.n.length)return u<1?sp:o;return {c:sp.c,n:sp.n.map((nd,j)=>nd.map((v,k)=>v+(o.n[j][k]-v)*u))}})}
  if(a&&b&&a.r&&b.r&&a.r.length===b.r.length)return {r:a.r.map((x,i)=>[x[0],lerp(x[1],b.r[i][1],u)])};
  return u<1?a:b}
function sample(tr,t){
  if(!tr)return undefined;const n=tr.length;
  if(t<=tr[0][0])return tr[0][1];if(t>=tr[n-1][0])return tr[n-1][1];
  let i=0;while(i<n-1&&tr[i+1][0]<=t)i++;
  const a=tr[i],b=tr[i+1];const u=ease(a[2],(t-a[0])/(b[0]-a[0]||1));
  return lerp(a[1],b[1],u)}
function dstr(subs){let d='';for(const sp of subs){const n=sp.n;if(!n.length)continue;d+='M'+n[0][0]+' '+n[0][1];const m=sp.c?n.length:n.length-1;for(let i=0;i<m;i++){const a=n[i],b=n[(i+1)%n.length];d+='C'+a[4]+' '+a[5]+' '+b[2]+' '+b[3]+' '+b[0]+' '+b[1]}if(sp.c)d+='Z'}return d}
const FONTS={'Helvetica':'Helvetica,Arial,sans-serif','HelveticaNeue':'"Helvetica Neue",Helvetica,Arial,sans-serif','Impact':'Impact,"Anton",sans-serif'};
function fontCss(name,wt){
  const base=(name||'').replace(/-?(Bold|Regular|Light|Medium|Semibold|SemiBold|Black|Heavy|Italic|Roman|Thin|ExtraBold|Caption|Book)/gi,'').replace(/([a-z])([A-Z])/g,'$1 $2').replace(/MT$/,'').trim();
  const w=/Black|Heavy|ExtraBold/i.test(name)?900:/Bold/i.test(name)?700:/Semi/i.test(name)?600:/Medium/i.test(name)?500:/Light|Thin/i.test(name)?300:400;
  const fam=FONTS[name&&name.split('-')[0]]||('"'+base+'","Inter",Helvetica,Arial,sans-serif');
  return {fam,w,it:/Italic/i.test(name)}}
let gid=0;
class LM{
  constructor(host,data,base,opt){
    this.host=host;this.d=data;this.base=base||'';this.opt=opt||{};this.t=0;this.playing=false;this.nodes=[];
    const W=data.w,H=data.h;
    const svg=this.svg=mk('svg',{viewBox:`0 0 ${W} ${H}`,preserveAspectRatio:'xMidYMid meet'});
    svg.style.cssText='width:100%;height:100%;display:block;overflow:hidden';
    this.defs=mk('defs');svg.appendChild(this.defs);
    const clip=mk('clipPath',{id:'lmclip'+(++gid)});clip.appendChild(mk('rect',{width:W,height:H}));this.defs.appendChild(clip);
    const root=mk('g',{'clip-path':`url(#${clip.id})`});svg.appendChild(root);this.root=root;
    this.scenes=data.scenes.map((s,i)=>{
      const g=mk('g');const bg=mk('rect',{width:W,height:H,fill:s.bg&&typeof s.bg==='string'?s.bg:'#fff'});g.appendChild(bg);
      const sc={g,s,nodes:this.buildList(s.nodes,g,[0,0])};root.appendChild(g);return sc});
    // timeline
    let tt=0;this.tl=[];
    data.scenes.forEach((s,i)=>{const tr=i>0?data.trans[i]:null;const td=tr&&tr.t==='push'?tr.d:0;if(td){this.tl.push({kind:'trans',i,t0:tt,t1:tt+td,tr});tt+=td}this.tl.push({kind:'scene',i,t0:tt,t1:tt+s.dur});tt+=s.dur});
    this.total=tt;
    host.appendChild(svg);this.seek(0)}
  buildList(list,parent,pa){const out=[];let cur=parent;const W=this.d.w,H=this.d.h;
    for(const n of list){
      if(n.mask){const id='lmm'+(++gid);const m=mk('mask',{id,maskUnits:'userSpaceOnUse',x:-W,y:-H,width:3*W,height:3*H});this.defs.appendChild(m);out.push(this.build(n,m,pa,true));const w=mk('g',{mask:`url(#${id})`});cur.appendChild(w);cur=w;continue}
      out.push(this.build(n,cur,pa))}
    return out}
  build(n,parent,pa,fw){
    const g=mk('g');parent.appendChild(g);const o={n,g,fw};const P=[pa[0]+n.T[0],pa[1]+n.T[1]];o.P=P;
    if(n.k==='g'){o.kids=this.buildList(n.kids,g,P)}
    else if(n.k==='p'){const p=mk('path');o.p=p;g.appendChild(p);p.setAttribute('d',dstr(n.paths||[]));if(n.rule)p.setAttribute('fill-rule','evenodd');
      if(fw){p.setAttribute('fill','#fff')}else{if(n.fill&&typeof n.fill==='object'&&n.fill.stops)p.setAttribute('fill',this.grad(n.fill));else p.setAttribute('fill',n.fill||'none');
      if(n.stroke){this.stroke(p,n.stroke)}}}
    else if(n.k==='i'){const im=mk('image',{href:this.base+n.src,width:n.iw,height:n.ih,preserveAspectRatio:'none'});const t=n.tf;im.setAttribute('transform',`matrix(${t.join(' ')})`);g.appendChild(im);o.im=im}
    else if(n.k==='t'){const pv=n.pv||[0.5,0.5];const W=n.auto?3000:n.w;const fo=mk('foreignObject',{x:P[0]-W*pv[0],y:P[1]-n.h*pv[1],width:Math.max(W,2),height:Math.max(n.h,2)});fo.style.overflow='visible';
      const div=document.createElement('div');div.style.cssText='width:100%;white-space:pre-wrap;word-break:normal;overflow-wrap:normal;margin:0;line-height:1.15;font-kerning:normal;';
      div.style.textAlign=n.auto?(pv[0]==0?'left':pv[0]==1?'right':'center'):(['left','center','right','justify'][n.al]||'left');if(n.auto)div.style.whiteSpace='pre';
      o.div=div;o.spans=[];let pos=0;
      for(const r of n.runs){const sp=document.createElement('span');const f=fontCss(r.f);sp.textContent=r.s;sp.style.cssText=`font-family:${f.fam};font-weight:${f.w};${f.it?'font-style:italic;':''}font-size:${r.z}px;letter-spacing:${r.ls}px;${r.c?'color:'+r.c+';':''}${r.u?'text-decoration:underline;':''}`;div.appendChild(sp);o.spans.push([sp,pos,pos+r.s.length]);pos+=r.s.length}
      fo.appendChild(div);g.appendChild(fo);o.fo=fo}
    return o}
  stroke(p,s,w,c){p.setAttribute('stroke',c||s.c);p.setAttribute('stroke-width',w==null?s.w:w);p.setAttribute('stroke-linecap',['butt','round','square'][s.cap]||'butt');p.setAttribute('stroke-linejoin',['miter','round','bevel'][s.join]||'round');
    const dp=s.dash||[0,0,0,0];if(dp.some(v=>v>0))p.setAttribute('stroke-dasharray',(dp[0]||s.w)+' '+(dp[1]||dp[0]||s.w))}
  grad(f){const id='lmg'+(++gid);let e;
    if(f.g===0){e=mk('linearGradient',{id,x1:0,y1:0,x2:1,y2:0})}else{e=mk('radialGradient',{id,cx:.5,cy:.5,r:.5})}
    for(const [r,c] of f.stops){const m=pc(c);e.appendChild(mk('stop',{offset:r,'stop-color':m?`rgb(${m[0]},${m[1]},${m[2]})`:c,'stop-opacity':m?m[3]:1}))}
    this.defs.appendChild(e);return `url(#${id})`}
  applyNode(o,t){
    const n=o.n,tr=n.tr||{};const S=(k,d)=>{const v=sample(tr[k],t);return v===undefined?d:v};
    const T=S('translation',n.T),Sc=S('scale',n.S),Ro=S('rotation',n.R),op=S('opacity',n.op),hid=S('hidden',n.hid),bl=S('blur',n.blur);
    const P=o.P;o.g.setAttribute('transform',`translate(${P[0]+T[0]-n.T[0]} ${P[1]+T[1]-n.T[1]}) rotate(${(Ro-n.R)*180/Math.PI}) scale(${n.S[0]?Sc[0]/n.S[0]:1} ${n.S[1]?Sc[1]/n.S[1]:1}) translate(${-P[0]} ${-P[1]})`);
    o.g.style.opacity=op;o.g.style.display=hid?'none':'';
    let filt='';if(bl>0.05)filt+=`blur(${bl}px) `;
    if(n.sh){const sb=S('shadowBlur',n.sh.r),so=S('shadowOffset',n.sh.o),sa=S('shadowAngle',n.sh.a),scol=S('shadowColor',n.sh.c);filt+=`drop-shadow(${(so*Math.cos(sa)).toFixed(1)}px ${(so*Math.sin(sa)).toFixed(1)}px ${(sb/2).toFixed(1)}px ${scol})`}
    o.g.style.filter=filt||'';
    if(n.bm)o.g.style.mixBlendMode=['normal','multiply','screen','overlay','darken','lighten'][n.bm]||'normal';
    if(n.k==='g'){for(const k of o.kids)this.applyNode(k,t)}
    else if(n.k==='p'){
      const pv=sample(tr.path,t);if(pv)o.p.setAttribute('d',dstr(pv));
      const fv=o.fw?undefined:sample(tr.fill,t);if(fv!==undefined){if(fv&&typeof fv==='object'&&fv.stops){if(!o.gf){o.gf=this.grad(fv)}o.p.setAttribute('fill',o.gf)}else o.p.setAttribute('fill',fv||'none')}
      if(n.stroke&&!o.fw){const sw=S('strokeWidth',n.stroke.w),sc=S('strokeColor',n.stroke.c);o.p.setAttribute('stroke-width',sw);o.p.setAttribute('stroke',sw>0?sc:'none')}}
    else if(n.k==='t'){
      const fs=sample(tr.t_fontSize,t),kn=sample(tr.t_kerning,t),tf=sample(tr.t_fill,t)||sample(tr.t_color,t);
      for(let i=0;i<o.spans.length;i++){const [sp,a,b]=o.spans[i];
        if(fs!==undefined){const base=n.runs[i].z;sp.style.fontSize=(typeof fs==='number'?fs:base)+'px'}
        if(kn!==undefined&&typeof kn==='number')sp.style.letterSpacing=kn+'px';
        if(tf){if(typeof tf==='string')sp.style.color=tf;else if(tf.r){let c=tf.r[0][1];for(const [ub,cc] of tf.r){if(a<ub){c=cc;break}c=cc}sp.style.color=c}}}}
  }
  seek(t){
    t=Math.max(0,Math.min(this.total,t));this.t=t;
    let seg=this.tl.find(s=>t>=s.t0&&t<s.t1)||this.tl[this.tl.length-1];
    const W=this.d.w,H=this.d.h;
    this.scenes.forEach(s=>{s.g.style.display='none';s.g.removeAttribute('transform')});
    if(seg.kind==='scene'){const sc=this.scenes[seg.i];sc.g.style.display='';const lt=Math.min(t-seg.t0,sc.s.dur);for(const o of sc.nodes)this.applyNode(o,lt)}
    else{const p0=(t-seg.t0)/(seg.t1-seg.t0),p=ease(seg.tr.c,p0),dir=seg.tr.dir||[-1,0];
      const A=this.scenes[seg.i-1],B=this.scenes[seg.i];
      A.g.style.display='';B.g.style.display='';
      for(const o of A.nodes)this.applyNode(o,A.s.dur);for(const o of B.nodes)this.applyNode(o,0);
      A.g.setAttribute('transform',`translate(${dir[0]*W*p} ${dir[1]*H*p})`);
      B.g.setAttribute('transform',`translate(${dir[0]*W*(p-1)} ${dir[1]*H*(p-1)})`)}
    if(this.opt.onTime)this.opt.onTime(t,this.total)}
  play(){if(this.playing)return;this.playing=true;let last=performance.now();const step=now=>{if(!this.playing)return;const dt=(now-last)/1000;last=now;let t=this.t+dt;if(t>=this.total+0.4)t=0;this.seek(t);this.raf=requestAnimationFrame(step)};this.raf=requestAnimationFrame(step)}
  pause(){this.playing=false;cancelAnimationFrame(this.raf)}
  destroy(){this.pause();this.svg.remove()}
}
window.LM=LM;
})();

// Fixture output from a simulated drawing model. No subject-specific code is
// loaded by the product. Exercise the same widget validator as real replies.
const style = `<style>
  body{--drawing-ink:color-mix(in srgb,var(--accent) 72%,var(--text))}
  header,footer,.controls,.stat{display:flex;align-items:center;gap:12px}
  header{justify-content:space-between}
  h3{font-weight:650;font-size:18px;line-height:1.4;margin:0 0 3px}
  p{margin:0;color:var(--muted);font-size:13px}
  .stat{font-size:14px;white-space:nowrap;color:var(--muted);gap:9px}
  output{font-size:26px;font-weight:650;letter-spacing:-.02em;color:var(--drawing-ink)}
  .chart{display:block;width:100%;margin:12px 0}
  svg text{font-size:13px;fill:var(--muted);font-variant-numeric:tabular-nums}
  .ink{fill:var(--text);font-weight:600}.blue{fill:var(--drawing-ink);font-weight:600}
  .axis{stroke:var(--border);stroke-width:1.4;fill:none}
  .grid{stroke:var(--divider);stroke-dasharray:4 5;fill:none}
  .guide{stroke:var(--drawing-ink);stroke-width:1.6;stroke-dasharray:4 4;fill:none}
  .curve{fill:none;stroke:var(--drawing-ink);stroke-width:2.5;stroke-linecap:round;stroke-linejoin:round}
  .dot{fill:var(--drawing-ink);stroke:var(--sketch-card-bg);stroke-width:2}
  footer{padding:10px 12px;border-radius:10px;background:var(--surface-subtle);font-size:14px}
  button{white-space:nowrap;font-size:13px;color:var(--text);line-height:1.5}
  .primary{background:var(--accent-soft);border-color:transparent;color:var(--drawing-ink);font-weight:600}
  .primary:hover{border-color:var(--accent)}button:disabled{opacity:.45}
  .fill{flex:1;min-width:0}
  label{display:flex;gap:8px;align-items:center}
  .tag{display:inline-flex;gap:6px;align-items:center;font-size:12px;color:var(--muted)}
  .tag i{width:9px;height:9px;border-radius:50%}
  .digits{font-variant-numeric:tabular-nums}
</style>`;

function sample(alt, body, script) {
  return { version:1, kind:'widget', alt, html: style + body + '<script>const byId=id=>document.getElementById(id);' + script + '</script>' };
}

const cos = sample('拖动角度，观察单位圆的横坐标与余弦曲线上的值',
`<header>
  <div><h3>从单位圆到余弦曲线</h3><p>圆上点的横坐标，就是同一角度下的余弦值。</p></div>
  <div class="stat"><span id="fn">cos 60°</span><span>=</span><output id="value"></output></div>
</header>
<svg class="chart" viewBox="0 0 680 236">
  <path class="axis" d="M12 111H235l-6-4m6 4-6 4 M122 215V9l-4 6m4-6 4 6"/>
  <text x="227" y="132">x</text><text x="104" y="14">y</text>
  <circle cx="122" cy="111" r="85" fill="none" stroke="var(--text)" stroke-width="1.6"/>
  <path id="tri" fill="var(--accent-soft)"/>
  <path id="arc" class="curve" style="stroke-width:1.6"/>
  <path id="projection" class="guide"/>
  <path id="radius" fill="none" stroke="var(--text)" stroke-width="1.9"/>
  <path id="adjacent" class="curve" style="stroke-width:4"/>
  <text x="106" y="129">O</text><text class="blue" id="theta">θ</text>
  <circle id="point" class="dot" r="5.5"/>
  <path class="grid" d="M264 16V214 M306 32H655M306 190H655M393 32V190M480 32V190M567 32V190M654 32V190"/>
  <path class="axis" d="M295 111H667l-6-4m6 4-6 4M306 197V16l-4 6m4-6 4 6"/>
  <text x="315" y="16" class="ink">cos θ</text><text x="665" y="131">θ</text>
  <g text-anchor="end"><text x="296" y="36">1</text><text x="292" y="115">0</text><text x="296" y="194">−1</text></g>
  <g text-anchor="middle"><text x="306" y="214">0</text><text x="393" y="214">π/2</text>
    <text x="480" y="214">π</text><text x="567" y="214">3π/2</text><text x="654" y="214">2π</text></g>
  <path id="wave" class="curve"/><path id="guide" class="guide"/><circle class="dot" r="5.5" id="cursor"/>
</svg>
<footer><label class="fill" for="angle">角度 θ<input class="fill" type="range" id="angle" min="0" max="360" step="1" value="60"></label>
<strong class="digits" style="min-width:40px" id="readout"></strong><button id="reset">恢复 60°</button></footer>`,
`const angle=byId("angle"), rad=a=>a*Math.PI/180;
const move=(id,x,y)=>{byId(id).setAttribute("cx",x);byId(id).setAttribute("cy",y)};
const path=(id,d)=>byId(id).setAttribute("d",d);
const curve=a=>[306+a*348/360,111-79*Math.cos(rad(a))];
path("wave",Array.from({length:181},(_,i)=>(i?"L":"M")+curve(i*2).join(" ")).join(" "));
function draw(){
  const a=Number(angle.value),t=rad(a),c=Math.cos(t),s=Math.sin(t);
  const x=122+85*c,y=111-85*s,[u,v]=curve(a);
  path("tri","M122 111L"+x+" "+y+"V111Z");
  path("arc",a===360?"M143 111A21 21 0 1 0 101 111A21 21 0 1 0 143 111":"M143 111A21 21 0 "+Number(a>180)+" 0 "+(122+21*c)+" "+(111-21*s));
  byId("theta").setAttribute("x",118+33*Math.cos(t/2));byId("theta").setAttribute("y",114-33*Math.sin(t/2));
  path("projection","M"+x+" "+y+"V111");
  path("radius","M122 111L"+x+" "+y);path("adjacent","M122 111H"+x);move("point",x,y);
  path("guide","M306 "+v+"H"+u+"V111");move("cursor",u,v);
  byId("fn").textContent="cos "+a+"°";byId("value").textContent=(Math.abs(c)<1e-8?0:c).toFixed(3);
  byId("readout").textContent=a+"°";
}
angle.addEventListener("input",draw);byId("reset").onclick=()=>{angle.value=60;draw()};draw()`);

const sort = sample('逐步比较相邻柱子的大小，观察冒泡排序',
`<header><div><h3>冒泡排序</h3><p>从左到右比较相邻的两个数，把较大的数移到右侧。</p></div>
<div class="stat">已比较<output id="count"></output>次</div></header>
<svg class="chart" viewBox="0 0 680 224">
  <path class="grid" d="M22 53H658M22 121H658"/><path class="axis" d="M22 189H658"/>
  <g id="bars"></g>
</svg>
<div class="controls" style="margin:0 10px 14px">
  <span class="tag"><i style="background:var(--accent)"></i>下一组</span>
  <span class="tag"><i style="background:var(--success)"></i>已归位</span>
  <span class="fill"></span><span id="order" class="digits" style="word-spacing:9px"></span>
</div>
<footer><span class="fill" id="explain"></span><button id="reset">重置</button><button class="primary" id="step">比较一步 →</button></footer>`,
`let a,i,end,n;
const bars=byId("bars"),step=byId("step");
function add(tag,attrs,label){
 const el=document.createElementNS("http://www.w3.org/2000/svg",tag);
 for(const k of Object.keys(attrs)) el.setAttribute(k,attrs[k]);
 if(label!==undefined)el.textContent=label;bars.appendChild(el);
}
function draw(note){
  bars.replaceChildren();
  a.forEach((v,j)=>{
    const x=70+j*90,h=v*16.5,active=end>0&&(j===i||j===i+1),done=!end||j>end;
    const color=active?"var(--drawing-ink)":done?"var(--success)":"var(--muted)";
    add("rect",{x:x-26,y:189-h,width:52,height:h,rx:6,fill:color,opacity:active||done?1:.24});
    add("text",{x,y:180-h,"text-anchor":"middle",style:"font-size:16px;font-weight:600;fill:"+color},v);
    if(active)add("circle",{cx:x,cy:205,r:3.2,fill:color});
  });
  byId("count").textContent=n;byId("order").textContent=a.join(" ");
  byId("explain").textContent=end?note:"升序排列完成，共比较 "+n+" 次。";step.disabled=!end;
}
function reset(){a=[7,3,5,2,9,4,6];i=0;end=a.length-1;n=0;draw("先比较 7 和 3，左侧较大时交换。")}
step.onclick=()=>{const l=a[i],r=a[i+1];if(l>r)[a[i],a[i+1]]=[r,l];n++;i++;
  if(i===end){i=0;end--}
  draw(l+(l>r?" > ":" ≤ ")+r+(l>r?"，交换位置。":"，保持原位。"));
};byId("reset").onclick=reset;reset()`);

const interest = sample('调整年利率，比较十年的投入本金与复利收益',
`<header><div><h3>复利如何积累</h3><p>一次投入 ¥10,000，每年将收益计入下一年的本金。</p></div>
  <div class="stat">第 10 年余额<output id="balance"></output></div></header>
<div class="controls" style="margin:18px 0 0">
  <span class="tag"><i style="background:var(--muted)"></i>初始本金</span>
  <span class="tag"><i style="background:var(--accent)"></i>累计收益</span>
  <span class="fill"></span><strong class="digits" style="font-size:14px;color:var(--success)" id="gain"></strong>
</div>
<svg class="chart" viewBox="0 0 680 203">
  <path class="axis" d="M66 163H672"/><g id="columns"></g><path class="curve" id="trend"/>
  <circle class="dot" r="5" id="latest"/>
</svg>
<footer><label>年利率<input type="number" id="rate" style="width:80px" min="0" max="30" step="0.5" value="5">%</label>
<span class="fill" style="text-align:center;color:var(--muted)">余额 = 本金 × (1 + 年利率)¹⁰</span><button id="reset">恢复 5%</button></footer>`,
`const rate=byId("rate"),columns=byId("columns");
const money=v=>"¥"+Math.round(v).toLocaleString("en-US");
function add(tag,attrs,label){
 const el=document.createElementNS("http://www.w3.org/2000/svg",tag);
 for(const k of Object.keys(attrs))el.setAttribute(k,attrs[k]);
 if(label!==undefined)el.textContent=label;columns.appendChild(el);
}
function draw(){
  const r=Math.max(0,Math.min(30,Number(rate.value)))/100;
  const balance=year=>10000*(1+r)**year,amount=balance(10),scale=136/Math.max(18000,amount);
  columns.replaceChildren();
  const base=163-10000*scale;
  add("path",{class:"grid",d:"M64 "+base+"H670"});
  add("text",{x:55,y:base+4,"text-anchor":"end"},"10,000");
  add("text",{x:55,y:167,"text-anchor":"end"},"0");
  let path="";
  for(let i=0;i<=10;i++){
    const x=86+56*i,y=163-balance(i)*scale;
    add("rect",{x:x-15,y:base,width:30,height:163-base,rx:3,fill:"var(--muted)",opacity:.17});
    add("rect",{x:x-15,y,width:30,height:base-y,rx:3,fill:"var(--accent)",opacity:.6});
    add("text",{x,y:187,"text-anchor":"middle"},i===0?"投入":i+" 年");
    path+=(i?"L":"M")+x+" "+y;
  }
  byId("trend").setAttribute("d",path);byId("latest").setAttribute("cx",646);byId("latest").setAttribute("cy",163-amount*scale);
  byId("gain").textContent="收益 +"+money(amount-10000);byId("balance").textContent=money(amount);
}
rate.oninput=draw;rate.onchange=()=>{rate.value=Math.max(0,Math.min(30,Number(rate.value)));draw()};
byId("reset").onclick=()=>{rate.value=5;draw()};draw()`);

export const widgets = {cos, sort, interest};

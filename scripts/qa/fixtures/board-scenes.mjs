// These are example model responses, used only by the isolated QA provider.
const frame = (kind,id,x,y,w,h,fields,tone='ink') => ({kind,id,x,y,w,h,tone,...fields});
const title = text => frame('text','title',.04,.015,.9,.105,{text,size:'lg',align:'left'});
const icon = (id,name,x,y,tone='accent',size=.056) => frame('icon',id,x,y,size,size*1.76,{name},tone);
const text = (id,value,x,y,w,tone='ink',size='md') => frame('text',id,x,y,w,.087,{text:value,size,align:'center'},tone);
const note = (id,value,x,y,w,tone='warning',style='highlight') => frame('callout',id,x,y,w,.105,{text:value,style},tone);
const shape = (id,label,x,y,w,shape='rounded',tone='accent',detail) => frame('box',id,x,y,w,.155,{label,shape,...(detail && {detail})},tone);
const line = (id,from,to,label,tone='accent',via) => ({kind:'arrow',id,from,to,tone,...(label && {label}),...(via && {via})});
const scene = (alt,elements) => ({version:2,kind:'canvas',alt,elements});
export const story = scene('西游记取经线路与师徒成长',[
  title('西游记 · 西行十万八千里'),
  icon('sun','sun',.79,.04,'warning',.09),
  {kind:'path',id:'peaks',points:[[.035,.335],[.15,.19],[.22,.28],[.34,.14],[.476,.32],[.605,.18],[.705,.37],[.775,.3],[.91,.262],[.97,.316]],tone:'teal'},
  {kind:'path',id:'snow',points:[[.29,.2],[.316,.187],[.347,.23],[.363,.192],[.396,.208]],tone:'teal'},
  {kind:'path',id:'trail',curve:'bezier',points:[[.09,.52],[.19,.44],[.18,.73],[.32,.59],[.52,.38],[.58,.365],[.64,.57],[.7,.74],[.82,.63],[.91,.47]],tone:'accent',dashed:true},
  ...[['castle','长安','奉命出发',.09,.52],['mountain','五行山','收悟空为徒',.32,.59],
    ['waves','流沙河','师徒会合',.55,.429],['flame','火焰山','三借芭蕉扇',.707,.65],['scroll','灵山','取得真经',.91,.47]]
    .flatMap(([name,label,desc,x,y],i)=>[
      {...icon('i'+i,name,x-.033,y-.148,i===3?'negative':'accent',.066),label},
      {kind:'ellipse',id:'p'+i,cx:x,cy:y,rx:.009,ry:.016,tone:'accent'},
      text('t'+i,label,x-.08,y+.008,.16),text('s'+i,desc,x-.08,y+.075,.16,'muted','sm'),
    ]),
  note('point','沿途的考验，也让师徒学会了彼此信任。',.232,.864,.536),
]);
export const portrait = scene('从石猴到斗战胜佛，孙悟空的形象与转变',[
  title('孙悟空 · 桀骜与担当'),
  {kind:'ellipse',id:'hero',cx:.5,cy:.49,rx:.136,ry:.242,tone:'warning'},
  icon('crown','crown',.45,.304,'warning',.1),text('name','齐天大圣',.39,.5,.22,'ink','lg'),
  text('origin','花果山 · 水帘洞',.39,.602,.22,'muted','sm'),
  shape('source','石猴出世',.028,.175,.22,'rounded','teal','从仙石中诞生'),
  shape('spirit','大闹天宫',.028,.65,.22,'rounded','negative','不服天庭拘束'),
  shape('skills','七十二变',.752,.175,.22,'rounded','violet','神通与机敏'),
  shape('duty','一路护送',.752,.65,.22,'rounded','accent','保护唐僧取经'),
  line('a',[.396,.346],[.25,.26],'出身','teal'),line('b',[.4,.653],[.25,.723],'性情','negative'),
  line('c',[.604,.347],[.75,.255],'本领','violet'),line('d',[.605,.646],[.75,.723],'使命','accent'),
  note('end','历经磨难，最终受封斗战胜佛。',.27,.866,.46),
]);
export const illustration = {...portrait, imageSlot:{
  caption:'孙悟空 · 花果山石猴',aspectRatio:'16:9',
  prompt:'横向水墨绘本，孙悟空正面居中，金箍在额前，双目炯炯，红围巾向右飘扬，背景远山和祥云。双侧留白，不画文字。',
  annotations:[
    line('band',[.12,.27],[.432,.28],'金箍','warning',[.28,.14]),
    line('eyes',[.87,.38],[.571,.46],'火眼金睛','negative',[.72,.32]),
    line('scarf',[.88,.88],[.652,.71],'迎风红巾','teal',[.74,.88]),
    note('insight','花果山 · 美猴王',.042,.79,.25,'warning','sticky'),
  ],
}};
export const handshake = scene('TCP 建立连接的三次握手',[
  title('TCP · 三次握手'),icon('a','browser',.117,.145),icon('b','server',.827,.145,'teal'),
  text('c','客户端',.055,.244,.18),text('s','服务器',.764,.244,.18),
  ...[.145,.855].map((x,i)=>({kind:'path',id:'axis'+i,points:[[x,.34],[x,.87]],dashed:true,tone:'muted'})),
  line('syn',[.152,.35],[.848,.46],'SYN   seq = x'),
  line('ack',[.848,.52],[.152,.63],'SYN + ACK   ack = x + 1','teal'),
  line('final',[.152,.69],[.848,.8],'ACK   ack = y + 1'),
  note('ok','双方确认收发能力，连接建立',.27,.871,.46,'positive'),
]);
export const motion = scene('从静止开始加速，位移与时间的平方成正比',[
  title('匀加速直线运动 · 位移如何增长？'),
  text('vertical','位移 / m',.029,.122,.137,'muted','sm'),
  ...[0,4,8,12,16].flatMap((v,i)=>[
    {kind:'path',id:'grid'+i,points:[[.105,.735-.03*v],[.512,.735-.03*v]],tone:'muted',dashed:true},
    text('unit'+i,String(v),.035,.691-.03*v,.05,'muted','sm'),
  ]),
  line('x',[.105,.735],[.536,.735],null,'ink'),
  line('y',[.105,.735],[.105,.218],null,'ink'),
  {kind:'path',id:'trajectory',curve:'smooth',points:[[.105,.735],[.205,.705],[.305,.615],[.405,.465],[.505,.255]],tone:'accent'},
  ...[0,1,2,3,4].flatMap(t=>[
    {kind:'ellipse',id:'p'+t,cx:.105+.1*t,cy:.735-.03*t*t,rx:.0075,ry:.0133,tone:'accent'},
    text('t'+t,String(t),.08+.1*t,.738,.05,'muted','sm'),
  ]),
  text('horizontal','时间 / s',.544,.69,.09,'muted','sm'),
  frame('formula','formula',.628,.12,.332,.21,{tex:'s = \\frac{1}{2}a t^2'},'accent'),
  frame('table','values',.65,.365,.294,.4,{columns:['时间 (s)','位移 (m)'],rows:[['1','1'],['2','4'],['3','9'],['4','16']]},'teal'),
  note('point','从静止开始，时间加倍，位移变为原来的 4 倍。',.193,.856,.614),
]);
export const architecture = scene('跨进程渲染与受控文件访问',[
  title('文件预览 · 从界面到存储'),
  frame('zone','front',.025,.19,.25,.575,{label:'渲染进程'},'accent'),
  frame('zone','main',.375,.19,.25,.575,{label:'主进程'},'violet'),
  frame('zone','data',.725,.19,.25,.575,{label:'工作区'},'teal'),
  icon('ui','browser',.117,.309,'accent',.066),icon('auth','lock',.467,.309,'violet',.066),icon('storage','file',.817,.309,'teal',.066),
  shape('panel','预览面板',.06,.485,.18),shape('check','校验路径',.41,.485,.18,'diamond','violet'),
  shape('file','文件',.76,.485,.18,'cylinder','teal'),line('go',[.24,.56],[.407,.56],'请求'),
  line('load',[.593,.56],[.757,.56],'读取','teal'),
  line('back',[.84,.77],[.16,.77],'仅返回预览内容','muted',[.5,1]),
]);
export const change = scene('把校验放在缓存写入之前',[
  title('变更 · 在写入前校验数据'),
  frame('zone','before',.03,.165,.42,.607,{label:'修改前'},'negative'),
  frame('zone','after',.55,.165,.42,.607,{label:'修改后'},'positive'),
  shape('input','原始数据',.138,.29,.205,'pill','muted'),
  line('unsafe',[.24,.45],[.24,.56],null,'negative'),shape('store','直接写入',.138,.565,.205,'cylinder','negative'),
  shape('verify','格式有效？',.655,.277,.21,'diamond','positive'),
  line('valid',[.735,.415],[.662,.565],'是','positive'),line('invalid',[.79,.415],[.858,.565],'否','negative'),
  shape('save','写入',.583,.565,.156,'cylinder','positive'),shape('stop','跳过',.782,.565,.156,'pill','negative'),
  line('diff',[.45,.47],[.547,.47],null,'ink'),
  note('rule','回归检查 · 无效数据不会覆盖上一次的有效结果',.21,.846,.58,'warning'),
]);

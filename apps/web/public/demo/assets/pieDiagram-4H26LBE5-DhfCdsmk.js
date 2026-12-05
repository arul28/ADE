import{APt as e,BNt as t,FPt as n,LNt as r,MPt as i,NMt as a,PMt as o,RNt as s,WMt as c,WNt as l,XPt as u,ZMt as d,ZPt as f,_Pt as p,bPt as m,eFt as h,gFt as g,hFt as _,jNt as v,kPt as y,wPt as b,zNt as x}from"./demo-shared-B_-s7GkR.js";function S(e,t){return t<e?-1:t>e?1:t>=e?0:NaN}function C(e){return e}function w(){var e=C,n=S,i=null,a=t(0),o=t(x),s=t(0);function c(t){var c,l=(t=r(t)).length,u,d,f=0,p=Array(l),m=Array(l),h=+a.apply(this,arguments),g=Math.min(x,Math.max(-x,o.apply(this,arguments)-h)),_,v=Math.min(Math.abs(g)/l,s.apply(this,arguments)),y=v*(g<0?-1:1),b;for(c=0;c<l;++c)(b=m[p[c]=c]=+e(t[c],c,t))>0&&(f+=b);for(n==null?i!=null&&p.sort(function(e,n){return i(t[e],t[n])}):p.sort(function(e,t){return n(m[e],m[t])}),c=0,d=f?(g-l*y)/f:0;c<l;++c,h=_)u=p[c],b=m[u],_=h+(b>0?b*d:0)+y,m[u]={data:t[u],index:c,value:b,startAngle:h,endAngle:_,padAngle:v};return m}return c.value=function(n){return arguments.length?(e=typeof n==`function`?n:t(+n),c):e},c.sortValues=function(e){return arguments.length?(n=e,i=null,c):n},c.sort=function(e){return arguments.length?(i=e,n=null,c):i},c.startAngle=function(e){return arguments.length?(a=typeof e==`function`?e:t(+e),c):a},c.endAngle=function(e){return arguments.length?(o=typeof e==`function`?e:t(+e),c):o},c.padAngle=function(e){return arguments.length?(s=typeof e==`function`?e:t(+e),c):s},c}var T=b.pie,E={sections:new Map,showData:!1,config:T},D=E.sections,O=E.showData,k=structuredClone(T),A={getConfig:_(()=>structuredClone(k),`getConfig`),clear:_(()=>{D=new Map,O=E.showData,p()},`clear`),setDiagramTitle:h,getDiagramTitle:n,setAccTitle:f,getAccTitle:e,setAccDescription:u,getAccDescription:y,addSection:_(({label:e,value:t})=>{if(t<0)throw Error(`"${e}" has invalid value: ${t}. Negative values are not allowed in pie charts. All slice values must be >= 0.`);D.has(e)||(D.set(e,t),g.debug(`added new section: ${e}, with value: ${t}`))},`addSection`),getSections:_(()=>D,`getSections`),setShowData:_(e=>{O=e},`setShowData`),getShowData:_(()=>O,`getShowData`)},j=_((e,t)=>{o(e,t),t.setShowData(e.showData),e.sections.map(t.addSection)},`populateDb`),M={parse:_(async e=>{let t=await a(`pie`,e);g.debug(t),j(t,A)},`parse`)},N=_(e=>`
  .pieCircle{
    stroke: ${e.pieStrokeColor};
    stroke-width : ${e.pieStrokeWidth};
    opacity : ${e.pieOpacity};
  }
  .pieOuterCircle{
    stroke: ${e.pieOuterStrokeColor};
    stroke-width: ${e.pieOuterStrokeWidth};
    fill: none;
  }
  .pieTitleText {
    text-anchor: middle;
    font-size: ${e.pieTitleTextSize};
    fill: ${e.pieTitleTextColor};
    font-family: ${e.fontFamily};
  }
  .slice {
    font-family: ${e.fontFamily};
    fill: ${e.pieSectionTextColor};
    font-size:${e.pieSectionTextSize};
    // fill: white;
  }
  .legend text {
    fill: ${e.pieLegendTextColor};
    font-family: ${e.fontFamily};
    font-size: ${e.pieLegendTextSize};
  }
`,`getStyles`),P=_(e=>{let t=[...e.values()].reduce((e,t)=>e+t,0),n=[...e.entries()].map(([e,t])=>({label:e,value:t})).filter(e=>e.value/t*100>=1);return w().value(e=>e.value).sort(null)(n)},`createPieArcs`),F={parser:M,db:A,renderer:{draw:_((e,t,n,r)=>{g.debug(`rendering pie chart
`+e);let a=r.db,o=i(),u=c(a.getConfig(),o.pie),f=v(t),p=f.append(`g`);p.attr(`transform`,`translate(225,225)`);let{themeVariables:h}=o,[_]=d(h.pieOuterStrokeWidth);_??=2;let y=u.textPosition,b=s().innerRadius(0).outerRadius(185),x=s().innerRadius(185*y).outerRadius(185*y);p.append(`circle`).attr(`cx`,0).attr(`cy`,0).attr(`r`,185+_/2).attr(`class`,`pieOuterCircle`);let S=a.getSections(),C=P(S),w=[h.pie1,h.pie2,h.pie3,h.pie4,h.pie5,h.pie6,h.pie7,h.pie8,h.pie9,h.pie10,h.pie11,h.pie12],T=0;S.forEach(e=>{T+=e});let E=C.filter(e=>(e.data.value/T*100).toFixed(0)!==`0`),D=l(w).domain([...S.keys()]);p.selectAll(`mySlices`).data(E).enter().append(`path`).attr(`d`,b).attr(`fill`,e=>D(e.data.label)).attr(`class`,`pieCircle`),p.selectAll(`mySlices`).data(E).enter().append(`text`).text(e=>(e.data.value/T*100).toFixed(0)+`%`).attr(`transform`,e=>`translate(`+x.centroid(e)+`)`).style(`text-anchor`,`middle`).attr(`class`,`slice`);let O=p.append(`text`).text(a.getDiagramTitle()).attr(`x`,0).attr(`y`,-400/2).attr(`class`,`pieTitleText`),k=[...S.entries()].map(([e,t])=>({label:e,value:t})),A=p.selectAll(`.legend`).data(k).enter().append(`g`).attr(`class`,`legend`).attr(`transform`,(e,t)=>{let n=22*k.length/2;return`translate(216,`+(t*22-n)+`)`});A.append(`rect`).attr(`width`,18).attr(`height`,18).style(`fill`,e=>D(e.label)).style(`stroke`,e=>D(e.label)),A.append(`text`).attr(`x`,22).attr(`y`,14).text(e=>a.getShowData()?`${e.label} [${e.value}]`:e.label);let j=512+Math.max(...A.selectAll(`text`).nodes().map(e=>e?.getBoundingClientRect().width??0)),M=O.node()?.getBoundingClientRect().width??0,N=450/2-M/2,F=450/2+M/2,I=Math.min(0,N),L=Math.max(j,F)-I;f.attr(`viewBox`,`${I} 0 ${L} 450`),m(f,450,L,u.useMaxWidth)},`draw`)},styles:N};export{F as diagram};
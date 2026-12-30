// Only derived balances use the new source. Original rows stay available in memory.
function coachBalances(food, daily, cutoff) {
  const byDate=new Map(daily.map(row=>[row.date,row]));
  return food.map(row=>{
    if(row.date<cutoff)return row;
    const day=byDate.get(row.date);
    const active=day?.partial_day===0 && Number.isFinite(day.calories_active) && day.calories_active>=0 ? day.calories_active : null;
    const net=active!=null && Number.isFinite(row.eaten_kcal) ? row.eaten_kcal-active : null;
    const deviation=net!=null && Number.isFinite(row.calorie_goal) ? net-row.calorie_goal : null;
    return {...row,activity_kcal:active,net_kcal:net,deviation_kcal:deviation};
  });
}

// This function runs in the isolated document, alongside healthHistory.
function coachActivities(fddb) {
  const {rows,days,cutoff}=health.workouts;
  const fetched=new Set(days);
  const climbing=s=>/boulder|climb|kletter/i.test(s);
  const sport={
    indoor_cycling:'Radfahren indoor',virtual_ride:'Virtuelles Radfahren',cycling:'Radfahren draußen',
    road_biking:'Rennradfahren',mountain_biking:'Mountainbiken',gravel_cycling:'Gravelbike',
    running:'Laufen',treadmill_running:'Laufband',trail_running:'Trailrunning',indoor_running:'Laufen indoor',
    fitness_equipment:'Fitnessgerät',elliptical:'Crosstrainer',indoor_cardio:'Kardio indoor',cardio:'Kardio',
    bouldering:'Bouldern',indoor_climbing:'Klettern indoor',rock_climbing:'Felsklettern',climbing:'Klettern',
    hiking:'Wandern',walking:'Gehen',swimming:'Schwimmen',lap_swimming:'Bahnschwimmen',
    rowing:'Rudern',indoor_rowing:'Rudern indoor',strength_training:'Krafttraining',activity:'Aktivität'
  };
  const events=[];
  for(const row of rows){
    const t=Date.parse(row.start_utc), b=Date.parse(row.end_utc);
    if(!(t<b))continue;
    const kind=String(row.type_key||'activity').toLowerCase();
    const recorded=health.parse(row.timer_seconds);
    const timer=recorded>0?recorded:NaN;
    let spans=[];
    if(row.intervals_json){
      try{
        const list=JSON.parse(row.intervals_json).map(([s,e])=>[Date.parse(s),Date.parse(e)]);
        if(list.every(([s,e],i)=>s<e && s>=t-3000 && e<=b+3000 && (!i||s>=list[i-1][1])) &&
           Math.abs(list.reduce((ms,[s,e])=>ms+e-s,0)-timer*1000)<=3000)spans=list;
      }catch{ /* Invalid timer markers fall back to the original elapsed interval. */ }
    }
    events.push({t,b,d:health.day(t),kind:'activity',source:'Garmin',climbing:climbing(kind),
      name:Object.hasOwn(sport,kind)?sport[kind]:kind.replace(/_/g,' ').replace(/^./,ch=>ch.toUpperCase()),
      timer,spans,kcal:health.parse(row.active_kcal)});
  }
  const historic=fddb.filter(e=>{
    if(e.d>=cutoff)return false;
    const climb=climbing(e.name);
    // Retain legacy climbing until a Garmin climbing entry covers the day.
    return (climb||!fetched.has(e.d))&&!events.some(v=>v.d===e.d&&v.climbing===climb);
  }).map(e=>({...e,source:'FDDB',climbing:climbing(e.name),spans:[],timer:(e.b-e.t)/1000}));
  return [...events,...historic].sort((x,y)=>x.t-y.t);
}

function coachHealthScript(script){
  const start=script.indexOf('function healthHistory(root){');
  const end=script.indexOf('function healthStatistics(){',start);
  if(start<0 || end<=start)throw Error('Vorlage für den Tagesverlauf fehlt');
  script=script.slice(0,start)+coachActivities.toString()+'\n'+healthHistory.toString()+'\n'+script.slice(end);
  const upgrade=(from,to)=>{
    if(script.split(from).length!==2)throw Error('Gesundheitsvorlage ist nicht kompatibel');
    script=script.replace(from,()=>to);
  };
  const payload=script.match(/const raw=atob\(document\.querySelector\('#health-source'\).textContent\);[\s\S]*?health.ingest\(JSON.parse\(await new Response\(stream\).text\(\)\)\);/);
  if(!payload)throw Error('Gesundheitsdaten-Vorlage fehlt');
  upgrade(payload[0],`const payload=JSON.parse(document.querySelector('#health-source').textContent);
    health.workouts=payload[3];
    health.ingest(payload);`);
  upgrade("Date.parse(d+'T'+clock+':00+01:00')","health.time(d,clock)");
  upgrade('return {meals,activities,daily,weight};','return {meals,activities:coachActivities(activities),daily,weight};');
  upgrade("activity:sum(a.map(e=>Number.isFinite(e.b)?(e.b-e.t)/minute:NaN))",
    "activity:a.length?(a.every(e=>Number.isFinite(e.timer))?sum(a.map(e=>e.timer/60)):NaN):(health.workouts.days.includes(d)?0:NaN)");
  upgrade('activityEnergy:sum(a.map(e=>e.kcal))',
    "activityEnergy:d<health.workouts.cutoff?food[2]:(r.partial_day==='0'&&parse(r.calories_active)>=0?parse(r.calories_active):NaN)");
  upgrade("activity:'FDDB-Aktivitätsdauer (min)',activityEnergy:'Aktivität (kcal)'",
    "activity:'Trainingsdauer (min)',activityEnergy:'Aktivitätsenergie (kcal)'");
  return script;
}

// Keep all four panels on one Berlin-time scale, including 23- and 25-hour days.
function healthHistory(root){
  const H=health, source=H.other(), fmt=(v,n=0)=>H.fmt(v,n), clock=t=>H.clock.format(t);
  const last=[...H.summaries].filter(([,r])=>r.partial_day==='0').at(-1)?.[0]??H.day(Date.now());
  const weekday=new Intl.DateTimeFormat('de-DE',{weekday:'short',timeZone:'Europe/Berlin'});
  const hours=minutes=>Number.isFinite(minutes)?Math.floor(minutes/60)+':'+String(minutes%60).padStart(2,'0')+' h':'—';
  const contains=(e,t)=>e.t<=t&&t<e.b;
  const visible={night:true,activity:true};
  // These limits apply to the plot only. Readings, summaries and tooltips use the raw data.
  const limits={hrLow:30,hrHigh:180,stressBB:100,steps:2000,floors:20,kcal:1500,hc:15};
  const clamp=(v,low,high)=>Math.max(low,Math.min(high,v));
  root.innerHTML=`<div class="tools history-nav">
    <div class="history-picker">
      <button type="button" data-move="-1" aria-label="Vortag">‹</button>
      <span class="history-date"><span class="history-weekday" aria-live="polite"></span><input aria-label="Bezugsdatum" type="date" name="date"></span>
      <button type="button" data-move="1" aria-label="Folgetag">›</button>
    </div>
    <div class="history-layers" role="group" aria-label="Hinterlegung im Tagesverlauf">
      <label><input type="checkbox" name="nightLayer" data-layer="night" checked>Schlaf</label>
      <label><input type="checkbox" name="activityLayer" data-layer="activity" checked>Aktivitäten</label>
    </div>
  </div><div class="timeline"><svg tabindex="0" role="group" aria-label="Synchronisierte Tageswerte"></svg></div>
  <small class="history-note" role="status"></small>`;
  const date=root.querySelector('[name="date"]'), svg=root.querySelector('svg'), timeline=root.querySelector('.timeline');
  date.value=last;
  timeline.addEventListener('selectstart',e=>e.preventDefault());
  timeline.addEventListener('contextmenu',e=>e.preventDefault());
  const tips=Array.from({length:4},()=>{
    const el=document.createElement('div');
    el.className='history-tip';el.setAttribute('role','tooltip');el.hidden=true;
    timeline.append(el);return el;
  });
  const icons={
    hr:'M1 9h4l2-5 3 10 3-7 2 2h4', stress:'M11 1 4 11h5l-1 8 8-11h-5z',
    bb:'M2 5h14v10H2z M16 8h2v4h-2 M5 10h8',
    steps:'M5 11c-2 0-3-3-3-5s1-4 3-4 3 2 3 4-1 5-3 5z M3 14h4 M13 16c-2 0-3-3-3-5s1-4 3-4 3 2 3 4-1 5-3 5z M11 19h4',
    floors:'M2 18h5v-5h5V8h5V3 M8 3H2v6 M2 3l6 6',
    kcal:'M2 2v5a3 3 0 0 0 6 0V2 M5 2v16 M15 18V2c-4 2-4 8 0 8',
    hc:'M4 16a4 4 0 0 1 0-6l6-6a4 4 0 0 1 6 6l-6 6a4 4 0 0 1-6 0z M7 7l6 6'
  };
  const c={hr:'#466F79',bb:'#665183',stress:'#AD574F',steps:'#416F60',floors:'#665183',hc:'#79518D',kcal:'#995E55'};
  function draw(){
    const d=date.value;
    if(!d)return;
    root.querySelector('.history-weekday').textContent=weekday.format(Date.parse(d+'T12:00:00Z')).replace(/\.$/,'');
    const a=H.time(d), b=H.time(H.shift(d,1)), span=b-a;
    const summary=H.summary(d,source), sleep=hours(Math.round(summary.sleep*60));
    const food=source.daily.get(d), deviation=food?.[4];
    const notes=[];
    if(summary.partial)notes.push('Garmin-Tag unvollständig.');
    if(d>=H.workouts.cutoff&&!Number.isFinite(deviation)){
      if(!Number.isFinite(summary.activityEnergy))notes.push('Tagesbilanz offen. Garmin-Aktivitätskalorien fehlen.');
      else notes.push('Tagesbilanz offen. FDDB-Tageswerte fehlen.');
    }
    root.querySelector('.history-note').textContent=notes.join(' ');
    svg.setAttribute('aria-label','Tagesverlauf. Schlafdauer '+sleep+'. Mit den Pfeiltasten Zeit auswählen.');
    tips.forEach(el=>el.hidden=true);

    const points=key=>(H.series.get(key)??[]).filter(e=>e.t>=a&&e.t<b);
    const values=list=>H.finite(list.map(e=>e.v));
    const hr=points('heart_rate_bpm'), bb=points('body_battery'), stress=points('stress');
    const steps=points('steps').filter(e=>e.t<e.b), floors=points('floors_ascended').filter(e=>e.t<e.b&&e.v>=0);
    const doses=H.doses.filter(e=>e.t>=a&&e.t<b&&e.name==='Hydrocortison'&&Number.isFinite(e.v));
    const meals=source.meals.filter(e=>e.t>=a&&e.t<b&&Number.isFinite(e.kcal));
    const active=steps.filter(e=>['active','highlyActive'].includes(e.status));
    const workouts=source.activities.filter(e=>e.t<b&&e.b>a);
    const blocks=workouts.flatMap(event=>(event.spans.length?event.spans:[[event.t,event.b]])
      .map(([t,b])=>({t,b,event}))).filter(e=>e.t<b&&e.b>a);
    const nights=[...H.summaries.values()].map(r=>({t:Date.parse(r.sleep_start_utc),b:Date.parse(r.sleep_end_utc)}))
      .filter(e=>e.t<b&&e.b>a);
    const hrValues=values(hr), bbValues=values(bb), stressValues=values(stress).filter(v=>v>=0&&v<=100);
    const eaten=Number.isFinite(food?.[1])?food[1]:H.sum(meals.map(e=>e.kcal));
    const budget=Number.isFinite(deviation)?(deviation<0?'−':deviation>0?'+':'')+fmt(Math.abs(deviation)):'—';
    const energy=Number.isFinite(eaten)?fmt(eaten)+' ('+budget+')':'—';
    const W=Math.max(250,Math.round(svg.clientWidth||720)), compact=W<480;
    // Fixed gutters keep the hour grid aligned when the day or balance changes.
    const left=compact?24:38, right=W-(compact?104:135);
    const top=4, gap=compact?10:14, base=compact?93:Math.min(135,Math.round(W*.18)+9);
    const panels=[.94,1.08,1.1,1.16].map((ratio,i)=>({i,h:Math.round(base*ratio)}));
    let first=top;
    for(const p of panels){p.y=first;p.end=p.y+p.h;first=p.end+gap;}
    const [pulse,battery,motion,intake]=panels;
    const bottom=intake.end, height=bottom+44, x=t=>left+(right-left)*(t-a)/span;
    const text=(xx,yy,value,size,color,weight=400,align='start')=>
      `<text x="${xx}" y="${yy}" text-anchor="${align}" font-size="${size}" font-weight="${weight}" fill="${color}">${H.esc(value)}</text>`;
    const rect=(xx,yy,w,h,fill,extra='')=>w>0&&h>0?
      `<rect x="${xx}" y="${yy}" width="${w}" height="${h}" fill="${fill}" ${extra}/>`:'';
    const line=(xx,y,xx2,y2,color,extra='')=>`<line x1="${xx}" x2="${xx2}" y1="${y}" y2="${y2}" stroke="${color}" ${extra}/>`;
    const ticks=[{t:a,num:0}];
    for(let t=a+60*H.minute;t<b;t+=60*H.minute){
      const num=Number(clock(t).slice(0,2));
      if(num%(compact?4:2)===0&&ticks.at(-1).num!==num)ticks.push({t,num});
    }
    ticks.push({t:b,num:24});
    let out='';
    for(const p of panels){
      const band=(e,fill)=>rect(x(Math.max(e.t,a)),p.y,x(Math.min(e.b,b))-x(Math.max(e.t,a)),p.h,fill);
      out+=`<g class="history-panel" data-panel="${p.i}">`+rect(left,p.y,right-left,p.h,'#F8FAFA');
      if(visible.night)for(const e of nights)out+=band(e,'#DFEFF0');
      if(visible.activity||p===motion){
        for(const e of active)out+=band(e,'#E7DEEB');
        for(const e of blocks)out+=band(e,p===motion?(e.event.climbing?'#F8C99F':'#B1D9F3'):'#E7DEEB');
      }
      for(const tick of ticks)out+=line(x(tick.t),p.y,x(tick.t),p.end,'#B6B4C2','stroke-opacity=".29"');
      out+=rect(left,p.y,right-left,p.h,'none','stroke="#DEE7E8"')+'</g>';
    }
    function plotLine(data,y,maxMinutes,tone,thickness){
      let last=null,path='',count=0;
      function flush(){
        if(count===1)out+=`<circle cx="${x(last.t)}" cy="${y(last.v)}" r="1.5" fill="${tone}"/>`;
        else if(count>1)out+=`<path d="${path}" stroke="${tone}" stroke-width="${thickness}" fill="none" stroke-linejoin="round" stroke-linecap="round"/>`;
        last=null;path='';count=0;
      }
      for(const e of data){
        if(!Number.isFinite(e.v)){flush();continue;}
        if(last&&e.t-last.t>maxMinutes*H.minute)flush();
        path+=(count?'L':'M')+x(e.t).toFixed(2)+' '+y(e.v).toFixed(2);count++;last=e;
      }
      flush();
    }
    // A small triangle at the edge distinguishes an overflow from an exact limit.
    function overflow(xx,p,down=false){
      const cx=clamp(xx,left+3,right-3), tip=down?p.end-1:p.y+1, dy=down?-5:5;
      out+=`<path class="scale-overflow" d="M${cx} ${tip}l-3 ${dy}h6Z" fill="#A64F57" stroke="white" stroke-width=".6"/>`;
    }
    const {hrLow:lo,hrHigh:hi}=limits;
    plotLine(hr,v=>pulse.end-(clamp(v,lo,hi)-lo)*(pulse.h-20)/(hi-lo),2,c.hr,compact?1:1.45);
    for(const e of hr)if(Number.isFinite(e.v)&&(e.v<lo||e.v>hi))overflow(x(e.t),pulse,e.v<lo);
    out+='<g class="history-sleep-duration" transform="translate('+(left+7)+' '+(top+5)+')">'+
      '<path d="M9 10A5 5 0 0 1 4 2a5 5 0 1 0 5 8Z" fill="none" stroke="#466F79" stroke-width="1.2"/>'+
      text(14,10,sleep,compact?11:13,c.hr,600)+'</g>';
    const y100=v=>battery.end-clamp(v,0,limits.stressBB)*(battery.h-4)/limits.stressBB;
    for(const e of stress){
      if(!(e.v>=0&&e.v<=100))continue;
      const w=x(Math.min(e.t+3*H.minute,b))-x(e.t);
      out+=rect(x(e.t),y100(e.v),w*.94,battery.end-y100(e.v),e.v<=25?'#8FBFC5':'#D0928D');
    }
    plotLine(bb,y100,3,c.bb,compact?1.8:2.7);
    const mid=motion.y+Math.round(motion.h*.63);
    function bars(data,extent,below,fill,max){
      for(const e of data){
        if(!(e.v>0))continue;
        const h=Math.min(e.v/max,1)*extent, w=x(Math.min(b,e.b))-x(e.t);
        out+=rect(x(e.t)+w*.055,below?mid:mid-h,w*.89,h,fill);
        if(e.v>max)overflow(x(e.t)+w/2,motion,below);
      }
    }
    bars(steps,mid-motion.y-6,false,'#699587',limits.steps);
    bars(floors,motion.end-mid-5,true,c.floors,limits.floors);
    out+=line(left,mid,right,mid,'#81A299');

    // One plotting height aligns 5/10 mg precisely with 500/1000 kcal.
    const intakeY=(value,max)=>intake.end-(intake.h-9)*clamp(value/max,0,1);
    for(const fraction of [1/3,2/3]){
      const y=intakeY(fraction,1);
      out+=line(left,y,right,y,'#79518D','stroke-opacity=".267" stroke-dasharray="3 4"');
    }
    const barWidth=compact?5:9;
    for(const e of meals){
      const y=intakeY(e.kcal,limits.kcal);
      const xx=clamp(x(e.t)-barWidth/2,left,right-barWidth);
      out+=rect(xx,y,barWidth,intake.end-y,'#995E55','opacity=".74"');
      if(e.kcal>limits.kcal)overflow(xx+barWidth/2,intake);
    }

    // Keep capsule centers apart in chronological order. Pool only colliding
    // neighbors and center each group on its original positions.
    const marks=doses.map(e=>({e,anchor:x(e.t),y:intakeY(e.v,limits.hc)})).sort((u,v)=>u.anchor-v.anchor);
    const pad=compact?9:11;
    const pitch=Math.min(pad*2,(right-left-2*pad)/Math.max(1,marks.length-1));
    const groups=[];
    for(const [i,m] of marks.entries()){
      let g={start:i,n:1,base:m.anchor-i*pitch};
      while(groups.length&&groups.at(-1).base>g.base){
        const prev=groups.pop();
        g={start:prev.start,n:prev.n+g.n,base:(prev.base*prev.n+g.base*g.n)/(prev.n+g.n)};
      }
      groups.push(g);
    }
    for(const g of groups){
      const base=clamp(g.base,left+pad,right-pad-(marks.length-1)*pitch);
      for(let i=g.start;i<g.start+g.n;i++)marks[i].x=base+i*pitch;
    }
    // Stems always start at the recorded time, even for simultaneous doses.
    for(const m of marks)out+=line(m.anchor,intake.end,m.x,m.y,'#977CA6','stroke-width="1.5"');
    for(const m of marks){
      out+=`<g class="hc-dose" transform="translate(${m.x} ${m.y}) rotate(-35) scale(${compact ? .85 : 1})">
        <rect x="-10" y="-5" width="20" height="10" rx="5" stroke="#fff" stroke-width="1.5" fill="${c.hc}"/>
        <line y1="-5" y2="5" stroke="#fff" stroke-width="1.5"/></g>`;
      if(m.e.v>limits.hc)overflow(m.x,intake);
    }
    function stat(p,ratio,k,title,value,unit){
      const center=p.y+Math.round(ratio*p.h), start=right+(compact?6:12);
      const size=k==='kcal'?(compact?11.5:15):(compact?14:17);
      out+=`<g class="track-icon" role="img" aria-label="${H.esc(title)}" transform="translate(${compact?0:5} ${center-10})">
        <title>${H.esc(title)}</title><path d="${icons[k]}" stroke="${c[k]}" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" fill="none"/></g>`;
      out+=text(start,center-2,value,size,c[k],650)+text(start,center+(compact?11:15),unit,compact?10.5:13,c[k]);
    }
    stat(pulse,.5,'hr','Herzfrequenz',fmt(H.avg(hrValues)),'Ø bpm');
    stat(battery,.26,'bb','Body Battery',bbValues.length?fmt(Math.min(...bbValues))+'–'+fmt(Math.max(...bbValues)):'—','Min–Max');
    stat(battery,.75,'stress','Stress',fmt(H.avg(stressValues)),'Ø Stress');
    stat(motion,.28,'steps','Schritte',fmt(Number.isFinite(summary.steps)?summary.steps:H.sum(values(steps))),'Schritte');
    stat(motion,.76,'floors','Etagen aufwärts',fmt(H.sum(values(floors)),1),'Etagen ↑');
    stat(intake,.27,'hc','Hydrocortison',fmt(summary.HC,2),'mg');
    stat(intake,.74,'kcal','Mahlzeiten und Tagesbilanz',energy,'kcal');
    for(const tick of ticks)out+=text(x(tick.t),bottom+15,tick.num,compact?10:12,'#49434F',400,'middle');
    svg.setAttribute('viewBox',`0 0 ${W} ${height}`);
    svg.innerHTML=out+`<line class="cursor" y1="${top}" y2="${bottom}" stroke="#49434F" stroke-dasharray="3 3" visibility="hidden"/>
      <g class="cursor-time" visibility="hidden" pointer-events="none"><rect x="-23" y="${bottom+19}" width="46" height="21" rx="5" fill="#FEFFFF" stroke="#DCE7E8"/>
      <text y="${bottom+33}" text-anchor="middle" fill="#49434F" font-size="12"></text></g>`;
    const cursor=svg.querySelector('.cursor'), cursorTime=svg.querySelector('.cursor-time');
    let fraction=.5;
    function clear(){
      cursor.setAttribute('visibility','hidden');cursorTime.setAttribute('visibility','hidden');
      tips.forEach(el=>el.hidden=true);
    }
    function inspect(f){
      const box=svg.getBoundingClientRect();
      if(!box.width||!box.height)return;
      fraction=Math.max(0,Math.min(1,f));
      const t=a+fraction*span,xx=x(t);
      cursor.setAttribute('x1',xx);cursor.setAttribute('x2',xx);cursor.setAttribute('visibility','visible');
      cursorTime.setAttribute('transform',`translate(${xx} 0)`);
      cursorTime.querySelector('text').textContent=t===b?'24:00':clock(t);
      cursorTime.setAttribute('visibility','visible');
      const read=[[],[],[],[]];
      const nearest=(list,tolerance)=>list.reduce((best,e)=>Math.abs(e.t-t)<=tolerance&&
        (!best||Math.abs(e.t-t)<Math.abs(best.t-t))?e:best,null);
      const startEnd=e=>clock(e.t)+'–'+clock(e.b);
      const reading=(i,label,v,unit='')=>{if(Number.isFinite(v))read[i].push(label+' '+fmt(v,1)+unit);};
      reading(0,'HF',nearest(hr,H.minute)?.v,' bpm');
      if(visible.night)for(const n of nights)if(contains(n,t))read[0].push('Schlaf '+startEnd(n));
      reading(1,'Body Battery',nearest(bb,1.5*H.minute)?.v);
      const stressAt=stress.find(e=>e.t<=t&&t<e.t+3*H.minute);
      if(stressAt?.v>=0&&stressAt.v<=100)reading(1,stressAt.v<=25?'Erholung':'Stress',stressAt.v);
      const step=steps.find(e=>contains(e,t)), floor=floors.find(e=>contains(e,t));
      if(step||floor)read[2].push(startEnd(step||floor));
      if(Number.isFinite(step?.v))read[2].push(fmt(step.v)+' Schritte');
      if(Number.isFinite(floor?.v))read[2].push(fmt(floor.v,1)+' Etagen ↑');
      {
        const hits=blocks.filter(e=>contains(e,t));
        if(!hits.length&&active.some(e=>contains(e,t)))read[2].push(step?.status==='highlyActive'?'Sehr aktiv':'Aktiv');
        for(const {event:e} of hits){
          const name=e.name.replace(/\s+\([^)]*\bkcal\b[^)]*\)$/i,'').trim();
          read[2].push(name+' · '+e.source,startEnd(e));
          const elapsed=(e.b-e.t)/1000;
          if(Number.isFinite(e.timer)){
            read[2].push(fmt(e.timer/60,1)+' min aktiv'+(elapsed-e.timer>1?' · '+fmt(elapsed/60,1)+' min gesamt':''));
            if(elapsed-e.timer>1&&!e.spans.length)read[2].push('Pausenzeiten unbekannt');
          }else read[2].push(fmt(elapsed/60,1)+' min gesamt');
        }
      }
      const proximity=span/(right-left);
      const nearDose=nearest(doses,Math.min(35*H.minute,proximity*9));
      const meal=nearest(meals,Math.min(25*H.minute,proximity*(barWidth/2+2)));
      if(nearDose)for(const e of doses.filter(e=>e.t===nearDose.t))read[3].push(clock(e.t)+' · HC '+fmt(e.v,2)+' mg');
      if(meal){
        read[3].push(clock(meal.t)+' · '+fmt(meal.kcal)+' kcal');
        reading(3,'Kohlenhydrate',meal.carb,' g');reading(3,'Protein',meal.protein,' g');reading(3,'Fett',meal.fat,' g');
      }
      const px=xx*box.width/W;
      tips.forEach((el,i)=>{
        el.hidden=!read[i].length;
        if(el.hidden)return;
        el.textContent=read[i].join('\n');
        const side=px+8+el.offsetWidth<=box.width?px+8:px-8-el.offsetWidth;
        const p=panels[i], center=(p.y+p.h/2)*box.height/height;
        el.style.left=Math.max(0,Math.min(side,box.width-el.offsetWidth))+'px';
        el.style.top=Math.max(0,Math.min(center-el.offsetHeight/2,box.height-el.offsetHeight))+'px';
      });
    }
    function pointer(e){
      const box=svg.getBoundingClientRect();
      if(!box.width)return;
      const px=(e.clientX-box.left)*W/box.width;
      const py=(e.clientY-box.top)*height/box.height;
      const hit=marks.find(m=>Math.abs(px-m.x)<=pad&&Math.abs(py-m.y)<=9);
      if(hit){inspect((hit.e.t-a)/span);return;}
      if(px<left||px>right){clear();return;}
      inspect((px-left)/(right-left));
    }
    svg.onpointerdown=e=>{
      if(e.pointerType==='touch'){
        if(!e.isPrimary)return;
        if(e.cancelable)e.preventDefault();
        svg.setPointerCapture?.(e.pointerId);
      }
      pointer(e);
    };
    svg.onpointermove=pointer;
    svg.onpointerleave=e=>{if(e.pointerType!=='touch')clear();};
    svg.onpointercancel=svg.onblur=clear;
    svg.onkeydown=e=>{
      if(e.key==='Escape'){clear();return;}
      const move={ArrowLeft:-1,ArrowRight:1,Home:0,End:0}[e.key];
      if(move==null)return;
      e.preventDefault();
      inspect(move?fraction+move*(e.shiftKey?15:1)*H.minute/span:e.key==='Home'?0:1);
    };
  }
  let observed=0;
  new ResizeObserver(([entry])=>{
    const width=entry.contentRect.width;
    if(width>0&&width!==observed){observed=width;draw();}
  }).observe(svg);
  date.addEventListener('change',draw);
  root.querySelectorAll('[data-layer]').forEach(input=>{
    input.checked=visible[input.dataset.layer];
    input.addEventListener('change',()=>{
      visible[input.dataset.layer]=input.checked;
      draw();
    });
  });
  root.querySelectorAll('[data-move]').forEach(button=>button.onclick=()=>{
    date.value=H.shift(date.value||last,+button.dataset.move);
    draw();
  });
  draw();
}


// Only full days with a confirmed workout import can represent ordinary walking.
// Keep the simulation independent of the historical balance and FDDB calorie data.
function coachStepDays(daily,workouts,activities,excludedDates){
  const eligible=new Set(workouts.days);
  for(const {date,type_key} of workouts.rows){
    if(type_key!=='walking')eligible.delete(date);
  }
  for(const {date,description} of activities){
    if(date<workouts.cutoff && /boulder|climb|kletter/i.test(description))eligible.delete(date);
  }
  for(const date of excludedDates)eligible.delete(date);
  const result=new Map(), seen=new Set();
  for(const {date,partial_day,steps_daily,calories_active} of daily){
    if(!eligible.has(date) || !/^\d{4}-\d{2}-\d{2}$/.test(date))continue;
    // A duplicate makes that day ambiguous. Never weight it twice.
    if(seen.has(date)){result.delete(date);continue;}
    seen.add(date);
    if(partial_day!==0 || !Number.isFinite(steps_daily) || steps_daily<=0 ||
       !Number.isFinite(calories_active) || calories_active<0)continue;
    result.set(date,[date,steps_daily,calories_active]);
  }
  return [...result.values()];
}

// Use calendar dates in Berlin, even while travelling or across DST changes.
function coachStepForecast(days,now=new Date()){
  const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Berlin',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
  const prior=n=>new Date(Date.parse(today+'T00:00:00Z')-n*86400000).toISOString().slice(0,10);
  const from=prior(14), through=prior(1);
  let count=0,steps=0,kcal=0;
  for(const [date,s,k] of days){
    if(date<from || date>through)continue;
    count++;steps+=s;kcal+=k;
  }
  return {from,through,count,factor:steps>0?1000*kcal/steps:null};
}

// This function runs inside the sandbox with the eligible rows from this load.
function coachStepSlider(days,stepsPerKm){
  const el=id=>document.getElementById('stepcalc-'+id);
  const slider=el('range');
  const fmt=(n,d=0)=>n.toLocaleString('de-DE',{maximumFractionDigits:d});
  const short=date=>date.slice(8)+'.'+date.slice(5,7)+'.';
  let model;
  function update(){
    const km=Number(slider.value), steps=Math.round(km*stepsPerKm);
    const kcal=model.factor===null?'—':fmt(Math.round(steps*model.factor/1000))+' kcal';
    el('km').textContent=fmt(km,1)+' km';
    el('steps').textContent=fmt(steps);
    el('kcal').textContent=kcal;
    slider.setAttribute('aria-valuetext',fmt(km,1)+' Kilometer, '+fmt(steps)+' Schritte, '+(model.factor===null?'Schätzung offen':kcal));
  }
  function refresh(){
    const next=coachStepForecast(days);
    if(model?.through===next.through)return;
    model=next;
    const {from,through,count,factor}=model;
    el('source').textContent=factor===null?'Keine geeigneten Garmin-Tage für die Schätzung':
      'Garmin · '+fmt(factor,1)+' kcal je 1.000 Schritte';
    el('period').textContent=short(from)+'–'+short(through)+' · '+count+' von 14 Tagen';
    update();
  }
  el('stride').textContent=fmt(stepsPerKm)+' Schritte/km · '+fmt(100000/stepsPerKm,1)+' cm pro Schritt';
  slider.addEventListener('input',update);
  document.addEventListener('visibilitychange',refresh);
  document.getElementById('data-calculator-tab').addEventListener('click',refresh);
  refresh();
  setInterval(refresh,60000);
}

// Organize the original, fully populated panels without changing storage keys.
function coachNavigation(doc){
 const main=doc.querySelector('nav[role="tablist"]');
 const oldButtons=[...main.querySelectorAll(':scope > button')];
 const section=name=>doc.querySelector('section[role="tabpanel"][aria-label="'+name+'"]');
 const data=section('Daten'), resources=section('Inspiration'), memory=section('Gedächtnis'), instructions=section('Anweisungen');
 const self=section('Selbsthilfe'), food=section('Ernährung'), successes=section('Erfolge'), insights=section('Erkenntnisse');
 if(![data,resources,memory,instructions,self,food,successes,insights].every(Boolean)||oldButtons.length!==8)throw Error('Navigationsvorlage ist nicht kompatibel');
 resources.id='coach-resources'; memory.id='coach-memory'; instructions.id='coach-instructions';
 const rnav=resources.querySelector(':scope > .subnav'), mnav=memory.querySelector(':scope > .subnav');
 const makeTab=(label,id,panel)=>{
   panel.id=id;panel.setAttribute('aria-labelledby',id+'-tab');panel.hidden=true;
   const button=doc.createElement('button');button.type='button';button.id=id+'-tab';button.textContent=label;
   button.setAttribute('role','tab');button.setAttribute('aria-controls',id);button.setAttribute('aria-selected','false');button.tabIndex=-1;return button;
 };
 // Both analytical views share a single tab; their existing settings and result nodes are unchanged.
 const dnav=data.querySelector(':scope > .subnav');
 const dayTab=doc.getElementById('data-history-tab'), simTab=doc.getElementById('data-calculator-tab');
 const biTab=doc.getElementById('data-bivariate-tab'), eventTab=doc.getElementById('data-event-tab');
 const biPanel=doc.getElementById('data-bivariate'), eventPanel=doc.getElementById('data-event');
 if(![dnav,dayTab,simTab,biTab,eventTab,biPanel,eventPanel].every(Boolean))throw Error('Datenansichten fehlen');
 dayTab.textContent='Tag';simTab.textContent='Sim';
 const patternPanel=doc.createElement('div');patternPanel.className='sheet';patternPanel.setAttribute('role','tabpanel');
 const patternTab=makeTab('Muster','data-patterns',patternPanel);
 dnav.insertBefore(patternTab,biTab);biTab.remove();eventTab.remove();
 data.insertBefore(patternPanel,biPanel);
 for(const [panel,label,cardClass] of [[biPanel,'Bivariate Zusammenhänge','body'],[eventPanel,'Ereignisbezogene Zusammenhänge','mind']]){
   const card=doc.createElement('details');card.className='personalcard pattern-card '+cardClass;
   const summary=doc.createElement('summary');summary.textContent=label;card.append(summary);
   const content=doc.createElement('div');content.className='personalbody pattern-content';
   panel.hidden=false;panel.removeAttribute('role');panel.removeAttribute('aria-labelledby');panel.classList.remove('sheet');
   content.append(panel);card.append(content);patternPanel.append(card);
 }
 const selfTab=makeTab('Selbsthilfe','resource-selfhelp',self), foodTab=makeTab('Kleiner Hunger','coach-nutrition',food);
 rnav.setAttribute('aria-label','Ressourcenansichten');rnav.append(selfTab,foodTab); resources.append(self,food);
 const successTab=makeTab('Erfolge','memory-successes',successes), insightTab=makeTab('Erkenntnisse','memory-insights',insights);
 const conversation=mnav.querySelector('#memory-conversations-tab'), situations=mnav.querySelector('#memory-situations-tab'), development=mnav.querySelector('#memory-development-tab');
 situations.textContent='Trigger';development.textContent='Entwicklung';
 mnav.replaceChildren(successTab,insightTab,situations,development,conversation);memory.append(successes,insights);
 // The raw tables remain available to existing chart scripts but no longer have a visible tab.
 const raw=doc.getElementById('memory-fddb');raw.hidden=true;raw.removeAttribute('role');raw.removeAttribute('aria-labelledby');raw.setAttribute('aria-hidden','true');
 for(const group of [rnav,mnav]){
   [...group.children].forEach((button,i)=>{button.setAttribute('aria-selected',String(i===0));button.tabIndex=i===0?0:-1;doc.getElementById(button.getAttribute('aria-controls')).hidden=i!==0;});
 }
 const labels=['Daten','Ressourcen','Gedächtnis','Anweisungen'], panels=[data,resources,memory,instructions], buttons=[oldButtons[0],oldButtons[1],oldButtons[6],oldButtons[7]];
 main.id='coach-main-nav';main.setAttribute('aria-label','Hauptnavigation');main.replaceChildren(...buttons);
 buttons[2].querySelector('svg').innerHTML='<path d="M12 7v14M3 4h4a5 5 0 0 1 5 3 5 5 0 0 1 5-3h4v15h-4a5 5 0 0 0-5 2 5 5 0 0 0-5-2H3z"/>';
 buttons.forEach((button,i)=>{
   const icon=button.querySelector('svg'), label=doc.createElement('span');label.textContent=labels[i];button.replaceChildren(icon,label);
   button.id='coach-main-tab-'+i;button.setAttribute('aria-controls',panels[i].id);button.setAttribute('aria-selected',String(i===0));button.tabIndex=i===0?0:-1;
   panels[i].dataset.mainPanel='true';panels[i].setAttribute('aria-labelledby',button.id);panels[i].hidden=i!==0;
 });
 // Keep the main navigation before the template scripts so initial listeners can bind.
 const care=[...instructions.querySelectorAll('.instruction-group')].find(group=>group.querySelector('h3')?.textContent.trim()==='Seitenpflege');
 if(!care)throw Error('Seitenpflege fehlt');
 const settings=doc.createElement('button');settings.type='button';settings.id='coach-connection-settings';settings.textContent='⚙ Verbindungseinstellungen';care.append(settings);
 // Instructions use the same two-level navigation, with original sections and content retained.
 const instructionGroups=[...instructions.querySelectorAll(':scope > .instruction-group')];
 const instructionNav=doc.createElement('div');instructionNav.className='subnav';instructionNav.setAttribute('role','tablist');instructionNav.setAttribute('aria-label','Anweisungsbereiche');
 const instructionTabs=[['Ansichten und Auswertung','Auswertung','instruction-evaluation'],['Coaching','Coaching','instruction-coaching'],['Datenquellen und Erfassung','Datenquellen','instruction-sources'],['Seitenpflege','Seitenpflege','instruction-maintenance']];
 for(const [name,label,id] of instructionTabs){
   const group=instructionGroups.find(item=>item.querySelector('h3')?.textContent.trim()===name);
   if(!group)throw Error('Anweisungsbereich fehlt: '+name);
   group.querySelector('h3').hidden=true;group.setAttribute('role','tabpanel');group.removeAttribute('aria-labelledby');
   const button=makeTab(label,id,group);instructionNav.append(button);instructions.append(group);
 }
 instructions.prepend(instructionNav);
 instructionNav.firstElementChild.setAttribute('aria-selected','true');instructionNav.firstElementChild.tabIndex=0;
 doc.getElementById('instruction-evaluation').hidden=false;
 // Keep the existing conversation records; remove the template's redundant introduction.
 for(const p of doc.querySelectorAll('#memory-conversations > p'))p.remove();
 // The single collection is already labeled by its tab, so show its content directly.
 for(const detail of [...food.querySelectorAll(':scope > details')]){
   if(detail.querySelector(':scope > summary')?.textContent.trim()!=='Kleiner Hunger')continue;
   const card=doc.createElement('div');card.className=detail.className;
   for(const child of [...detail.children])if(child.tagName!=='SUMMARY')card.append(child);
   detail.replaceWith(card);
 }
 // Newly loaded accordions start closed, including dynamically loaded content.
 for(const detail of doc.querySelectorAll('details[open]'))detail.removeAttribute('open');
 const script=doc.createElement('script');script.textContent='('+coachNavigationInteractions.toString()+')();';doc.body.append(script);
}
function coachNavigationInteractions(){
 const main=document.getElementById('coach-main-nav'), groups=[main,...document.querySelectorAll('.subnav')];
 const send=(type,extra={})=>parent.postMessage({type,...extra},'*');
 function snapshot(){return Object.fromEntries(groups.map(group=>[group===main?'main':group.parentElement.id,group.querySelector('[aria-selected="true"]')?.id]));}
 for(const button of main.querySelectorAll('button')){
   button.addEventListener('click',()=>{for(const item of main.children)item.tabIndex=item===button?0:-1;window.scrollTo(0,0);});
   button.addEventListener('keydown',event=>{
     const buttons=[...main.children], index=buttons.indexOf(button), last=buttons.length-1;
     const target=event.key==='ArrowRight'?(index+1)%buttons.length:event.key==='ArrowLeft'?(index+last)%buttons.length:event.key==='Home'?0:event.key==='End'?last:-1;
     if(target<0)return;event.preventDefault();buttons[target].click();buttons[target].focus();
   });
 }
 let restoring=false;
 for(const group of groups)group.addEventListener('click',event=>{
   if(!restoring&&event.target.closest('button[role="tab"]'))send('fitcoach-nav',{state:snapshot()});
 });
 window.addEventListener('message',event=>{
   if(event.source!==parent||event.data?.type!=='fitcoach-restore')return;
   restoring=true;for(const group of groups.slice(1)){const id=event.data.state?.[group.parentElement.id];const b=id&&document.getElementById(id);if(b&&group.contains(b))b.click();}
   const b=document.getElementById(event.data.state?.main||'');if(b&&main.contains(b))b.click();restoring=false;
 });
 document.getElementById('coach-connection-settings').onclick=()=>send('fitcoach-settings');
 let start=null,armed=false;
 const indicator=document.createElement('div');indicator.id='coach-refresh-indicator';indicator.hidden=true;indicator.setAttribute('role','status');document.body.append(indicator);
 document.addEventListener('touchstart',event=>{
   const t=event.touches[0];start=event.touches.length===1&&window.scrollY<=1&&!event.target.closest('button,input,textarea,select,svg,.timeline,.tablewrap')?{x:t.clientX,y:t.clientY}:null;armed=false;
 },{passive:true});
 document.addEventListener('touchmove',event=>{
   if(!start||event.touches.length!==1)return;const t=event.touches[0],dy=t.clientY-start.y,dx=Math.abs(t.clientX-start.x);
   if(dx>35||dy<0){start=null;indicator.hidden=true;return;}
   if(dy>20&&dy>dx*1.4){if(event.cancelable)event.preventDefault();armed=dy>=85;indicator.textContent=armed?'Loslassen zum Aktualisieren':'Zum Aktualisieren ziehen';indicator.hidden=false;}
 },{passive:false});
 const finish=event=>{if(armed&&event.type==='touchend'){indicator.textContent='Aktualisiere …';send('fitcoach-refresh');setTimeout(()=>{indicator.hidden=true},3000);}else indicator.hidden=true;start=null;armed=false;};
 document.addEventListener('touchend',finish,{passive:true});document.addEventListener('touchcancel',finish,{passive:true});
 send('fitcoach-ready');
}

function renderCoach(db){
 const query=(sql)=>{const a=db.exec(sql)[0];return a?a.values.map(row=>Object.fromEntries(a.columns.map((k,i)=>[k,row[i]]))):[]};
 const snapshot=query('SELECT html FROM original_snapshot LIMIT 1')[0];
 if(!snapshot)throw Error('HTML-Vorlage fehlt');
 const doc=new DOMParser().parseFromString(typeof snapshot.html==='string'?snapshot.html:new TextDecoder().decode(snapshot.html),'text/html');
 const all=(s)=>Array.from(doc.querySelectorAll(s));
 // Resource images are private BLOBs in the current SQLite database.
 const gallery=doc.getElementById('inspiration-images');
 if(gallery&&query("SELECT name FROM sqlite_master WHERE type='table' AND name='media'").length){
  const existing=[...gallery.querySelectorAll('img')], sample=existing[0];
  const parent=sample?.parentElement||gallery;
  const marker=doc.createComment('dynamic resource images');
  parent.insertBefore(marker,sample||null);
  const allowedImageTypes=new Set(['image/png','image/jpeg','image/webp','image/gif']);
  for(const img of existing)img.remove();
  for(const row of query('SELECT title,mime_type,content FROM media ORDER BY position,id')){
   if(!allowedImageTypes.has(row.mime_type)||!row.content?.length)continue;
   const bytes=row.content;let base64='';
   // 0x6000 is divisible by 3, so independent chunks preserve base64 boundaries.
   for(let i=0;i<bytes.length;i+=0x6000)base64+=btoa(String.fromCharCode(...bytes.subarray(i,i+0x6000)));
   const img=sample?sample.cloneNode(false):doc.createElement('img');
   img.alt=row.title||'';img.src='data:'+row.mime_type+';base64,'+base64;
   parent.insertBefore(img,marker);
  }
  marker.remove();
 }

 const val=x=>x==null?'':String(x);
 function fill(table,rows,cols,notes=false){
  if(!table)throw Error('Tabellenvorlage fehlt');
  const first=table.rows[0];if(!first)throw Error('Tabellenkopf fehlt');
  const header=first.cloneNode(true);table.replaceChildren();const body=doc.createElement('tbody');table.append(body,);body.append(header);
  for(const row of rows){const tr=doc.createElement('tr');const day=Date.parse(row[cols[0]])/86400000;tr.className='day-'+(Number.isFinite(day)?Math.abs(day%2):0);
   if(notes&&row.scale_note)tr.dataset.scaleNote=row.scale_note;
   for(const c of cols){const td=doc.createElement('td');td.textContent=val(row[c]);tr.append(td)}body.append(tr)}
 }
 fill(doc.querySelector('#weighttable'),query('SELECT * FROM weight ORDER BY date DESC'),['date','weight_kg'],true);
 fill(doc.querySelector('#cycletable'),query('SELECT * FROM cycle ORDER BY menstruation_start DESC'),['menstruation_start','menstruation_end','pms_start_observed']);
 const cutoff='2026-12-28';
 const food=query('SELECT * FROM fddb_daily ORDER BY date DESC');
 const daily=query('SELECT * FROM garmin_daily ORDER BY date');
 const balance=coachBalances(food,daily,cutoff);
 const colsDaily=['date','calorie_goal','eaten_kcal','activity_kcal','net_kcal','deviation_kcal','carbs_g','fat_g','protein_g'];
 const dailyTable=doc.querySelector('#dailytable');
 fill(dailyTable,balance,colsDaily);
 const caption=doc.createElement('caption');
 caption.textContent='Aktivitätskalorien bis 27.12.2026 aus FDDB, ab 28.12.2026 aus vollständigen Garmin-Tagen. Ein Strich kennzeichnet fehlende Werte.';
 caption.style.cssText='caption-side:top;text-align:left;font-size:13px;color:#716474;white-space:normal';
 dailyTable.prepend(caption);
 if(food.some(row=>row.date>=cutoff)){
  const details=doc.createElement('details'), heading=doc.createElement('summary');
  heading.textContent='FDDB-Originalwerte';
  const raw=doc.createElement('table'), wrap=doc.createElement('div');
  raw.id='fddb-original'; raw.append(dailyTable.rows[0].cloneNode(true)); fill(raw,food,colsDaily);
  wrap.className='tablewrap'; wrap.append(raw);details.append(heading,wrap);
  dailyTable.parentElement.after(details);
 }
 const note=doc.createElement('small');
 note.id='balance-note';
 doc.querySelector('#butterstats').after(note);
 const available=new Set(query("SELECT name FROM sqlite_master WHERE type='table'").map(r=>r.name));
 const workouts={
  cutoff,
  rows:available.has('garmin_workouts')?query('SELECT date,type_key,start_utc,end_utc,timer_seconds,intervals_json,active_kcal FROM garmin_workouts ORDER BY start_utc'):[],
  days:available.has('garmin_workout_days')?query('SELECT date FROM garmin_workout_days ORDER BY date').map(r=>r.date):[]
 };
 const tables=all('#memory-fddb table');
 fill(tables.find(t=>t.rows[0]?.cells[3]?.textContent.includes('Lebensmittel')),query('SELECT * FROM meals ORDER BY date DESC,start_time DESC'),['date','start_time','end_time','description','kcal','carbs_g','fat_g','protein_g']);
 const activities=query('SELECT * FROM activities ORDER BY date DESC,start_time DESC');
 fill(tables.find(t=>t.rows[0]?.cells[3]?.textContent==='Aktivität'),activities,['date','start_time','end_time','description','kcal']);
 fill(doc.querySelector('#medication-screenshot-source table'),query('SELECT * FROM medication_screenshot ORDER BY date DESC,time DESC'),['date','time','medication','dose','unit']);
 const columns=['garmin_timeseries','garmin_daily','medication_history'].map(t=>{
  const cols=query('PRAGMA table_info('+t+')').map(r=>r.name).filter(c=>!['row_id','local_date','original_row_json'].includes(c));
  const rows=query('SELECT * FROM '+t+' ORDER BY '+(t==='garmin_daily'?'date':'timestamp_utc'));
  return [cols,...rows.map(r=>cols.map(c=>val(r[c])))];
 });
 columns.push(workouts);
 const data=doc.querySelector('#health-source');if(!data)throw Error('Gesundheitsdaten-Vorlage fehlt');
 data.type='application/json';data.textContent=JSON.stringify(columns).replace(/</g,'\\u003c');
 const content=query('SELECT * FROM coaching_content ORDER BY position,id');
 const groups=new Map();
 for(const r of content){const key=JSON.stringify([r.category,r.subgroup]);if(!groups.has(key))groups.set(key,[]);groups.get(key).push(r)}
 function safeCard(r,tag){
  const template=doc.createElement('template');template.innerHTML=r.original_html||'';
  const root=template.content.firstElementChild;
  // Only passive HTML content; no executable markup, external images, or event handlers.
  const allowed=new Set(['DETAILS','SUMMARY','ARTICLE','DIV','P','SPAN','H2','H3','H4','H5','UL','OL','LI','STRONG','B','EM','I','BR','HR','TABLE','THEAD','TBODY','TR','TH','TD','SMALL','BLOCKQUOTE','CODE','PRE','A','IMG']);
  if(root&&root.tagName===tag){
   for(const e of [root,...root.querySelectorAll('*')]){
    if(!allowed.has(e.tagName)){e.remove();continue;}
    for(const a of [...e.attributes]){
     if(!['class','aria-label','role','open','colspan','rowspan','alt','title','src','href'].includes(a.name))e.removeAttribute(a.name);
     else if(a.name==='href')e.removeAttribute(a.name);
     else if(a.name==='src'&&!/^data:image\/(png|jpeg|webp|gif);base64,/i.test(a.value))e.removeAttribute(a.name);
    }
   }
   return root;
  }
  const card=doc.createElement(tag),heading=doc.createElement(tag==='DETAILS'?'summary':'h3'),body=doc.createElement('div');body.className='source';
  heading.textContent=[r.date,r.title===r.date?null:r.title].filter(Boolean).join(' · ')||'Eintrag';body.textContent=r.body_text||'';card.append(heading,body);return card;
 }
 for(const [key,rows] of groups){
  const [category,subgroup]=JSON.parse(key);
  const section=all('section[role=tabpanel]').find(e=>e.getAttribute('aria-label')===category);
  if(!section)continue;
  let target=subgroup?doc.getElementById(subgroup):section;
  if(category==='Anweisungen')target=[...section.querySelectorAll('.instruction-group')].find(e=>e.querySelector('h3')?.textContent.trim()===subgroup);
  if(!target)continue;
  const tag=category==='Erfolge'?'ARTICLE':'DETAILS';
  const old=[...target.querySelectorAll(tag.toLowerCase())].filter(e=>!e.parentElement.closest(tag.toLowerCase())&&!e.closest('#memory-fddb'));
  if(!old.length&&subgroup==='memory-fddb')continue;
  const anchor=old[0], parent=anchor?.parentNode||target;
  const marker=doc.createComment('dynamic');if(anchor)parent.insertBefore(marker,anchor);else parent.append(marker);
  for(const e of old)e.remove();
  for(const r of rows.filter(r=>r.title!=='Einleitung'))parent.insertBefore(safeCard(r,tag),marker);
  marker.remove();
 }
 // Keep original calculations, but read normalized rows instead of the archived gzip payload.
 const scripts=all('script');
 let patched=false;
 for(const sc of scripts){
  if(sc.id==='health-source')continue;
  if(sc.src)throw Error('Unerwartete externe Skriptquelle in Vorlage');
  // Preserve the original chart and distinguish travel-scale measurements.
  if(sc.textContent.includes("v.note?'fill=\"#fff\" stroke=\"#719EA5\" stroke-width=\"2\"':'fill=\"#719EA5\"'")){
   sc.textContent=sc.textContent
    .replace("v.note?'fill=\"#fff\" stroke=\"#719EA5\" stroke-width=\"2\"':'fill=\"#719EA5\"'","v.note==='Reisewaage'?'fill=\"#7588AE\"':v.note?'fill=\"#fff\" stroke=\"#719EA5\" stroke-width=\"2\"':'fill=\"#719EA5\"'")
    .replace("dot.setAttribute('fill',v.note?'#fff':'#49434F')","dot.setAttribute('fill',v.note==='Reisewaage'?'#7588AE':v.note?'#fff':'#49434F')")
    .replace("dot.setAttribute('stroke',v.note?'#719EA5':'white')","dot.setAttribute('stroke',v.note==='Reisewaage'?'#7588AE':v.note?'#719EA5':'white')");
  }
  if(sc.textContent.includes("tabs([...document.querySelectorAll('nav > button')]")){
   sc.textContent=sc.textContent.replace("tabs([...document.querySelectorAll('nav > button')],[...document.querySelectorAll('section[role=tabpanel]')]);","tabs([...document.querySelectorAll('#coach-main-nav > button')],[...document.querySelectorAll('section[data-main-panel]')]);");
  }
  if(sc.textContent.includes('async function startHealth()')){
   sc.textContent=coachHealthScript(sc.textContent);
   patched=true;
  }
  if(sc.textContent.includes('function progress(){')){
   sc.textContent=sc.textContent.replace('function progress(){',`function progress(){
    const missing=[...document.querySelectorAll('#dailytable tr.day-0,#dailytable tr.day-1')]
      .filter(r=>r.cells[0].textContent>=FC.start&&r.cells[0].textContent<=iso(today())&&r.cells[5].textContent.trim()==='');
    document.getElementById('balance-note').textContent=missing.length
      ?'Bilanz offen für '+missing.map(r=>r.cells[0].textContent.split('-').reverse().join('.')).join(', ')+'. Diese Tage sind noch nicht eingerechnet.':'';
    `);
  }
  if(sc.textContent.includes('function latestBalance(){')){
   sc.textContent=sc.textContent
    .replace("if(!raw ||", "if(date<FC.start || date>iso(today()) ||")
    .replace("const value=Number(raw);", "if(!raw){latest=date;balance=null;continue;} const value=Number(raw);")
    .replace("return balance;", "return {balance,latest};")
    .replace("const balance=latestBalance();","const {balance,latest}=latestBalance();")
    .replace("prefix+'Butterpäckchen am letzten FDDB-Tag'", "'Butterpäckchen'+(latest?' '+latest.slice(8,10)+'.'+latest.slice(5,7)+'.':'')")
    .replace("'Keine FDDB-Tagesdaten mit gültigem Saldo.'","'Tagesbilanz offen'");
  }
 }
 if(!patched)throw Error('Gesundheitsskript konnte nicht angepasst werden');

 // User-specific exclusions live in the private database.
 const stepsPerKm=1400;
 const exclude=query("SELECT value_json FROM settings WHERE key='simulationExcludedDates'")[0];
 const skip=exclude?JSON.parse(exclude.value_json):[];
 const stepDays=available.has('garmin_workouts') && Array.isArray(skip)
  ?coachStepDays(daily,workouts,activities,skip):[];
 const nav=doc.querySelector('#coach-data > .subnav'), dataSection=doc.querySelector('#coach-data');
 if(nav&&dataSection&&!doc.getElementById('data-calculator')){
  const tab=doc.createElement('button');tab.type='button';tab.id='data-calculator-tab';tab.setAttribute('role','tab');tab.setAttribute('aria-controls','data-calculator');tab.setAttribute('aria-selected','false');tab.tabIndex=-1;tab.textContent='Simulation';
  const panel=doc.createElement('div');panel.id='data-calculator';panel.className='sheet';panel.hidden=true;panel.setAttribute('role','tabpanel');panel.setAttribute('aria-labelledby',tab.id);
  panel.innerHTML=`<div class="stepcalc">
   <div class="stepcalc-values">
    <div><small>Strecke</small><div id="stepcalc-km"></div></div>
    <div><small>Schritte</small><div id="stepcalc-steps"></div></div>
    <div><small title="Geschätzte Garmin-Aktivitätskalorien">Prognose</small><div id="stepcalc-kcal"></div></div>
   </div>
   <input id="stepcalc-range" type="range" min="0" max="24" step="0.2" value="10"
    aria-label="Geplante Strecke und Schritte" aria-describedby="stepcalc-source stepcalc-period">
   <div class="stepcalc-info"><span id="stepcalc-source"></span><span id="stepcalc-period"></span></div>
   <small id="stepcalc-stride"></small>
  </div>`;
  nav.append(tab);dataSection.append(panel);
  const calculatorScript=doc.createElement('script');
  calculatorScript.textContent='(()=>{'+coachStepForecast.toString()+'\n('+coachStepSlider.toString()+')('+
    JSON.stringify(stepDays)+','+JSON.stringify(stepsPerKm)+');})();';
  doc.body.append(calculatorScript);
 }
 const portion=doc.getElementById('portion-butter'), cumulative=doc.getElementById('butterstats')?.closest('.buttersection');
 if(portion&&cumulative&&portion.parentElement===cumulative.parentElement)cumulative.before(portion);
 coachNavigation(doc);
 // Scoped touch interaction styles; keyboard focus stays visible.
 const timelineStyle=doc.createElement('style');timelineStyle.textContent=`
html,body{overscroll-behavior-y:contain}
body{padding-bottom:calc(88px + env(safe-area-inset-bottom,0px))!important}
#coach-main-nav{position:fixed!important;top:auto!important;bottom:0;left:0;right:0;z-index:100;display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:4px;background:#E7DFE8;border:0;border-top:1px solid #C9BBC8;padding:5px 4px calc(5px + env(safe-area-inset-bottom,0px));box-shadow:0 -3px 12px #49434F10}
#coach-main-nav button{min-width:0;max-width:100%;margin:0;padding:8px 1px;gap:5px;border:0;border-radius:10px;color:#49434F;background:transparent;font-size:clamp(9px,2.85vw,13px);font-weight:500;line-height:1.25}
#coach-main-nav button .navicon{width:24px;height:24px}
#coach-main-nav button span{white-space:nowrap}
#coach-main-nav button[aria-selected=true],#coach-main-nav button[aria-selected=true]:hover{background:#876681;color:#fff;font-weight:600}
#coach-main-nav button[aria-selected=true]:after{display:none}
#coach-resources>section,#coach-memory>section{padding:0}
#coach-connection-settings{display:block;margin:12px 0 0;border:1px solid #C9BBC8;border-radius:10px;padding:8px 12px;background:#F1EDF2;color:#49434F}
#coach-refresh-indicator{position:fixed;top:4px;left:50%;transform:translateX(-50%);z-index:200;background:#49434F;color:white;padding:6px 12px;border-radius:20px;font-size:13px;white-space:nowrap}
#data-calculator .stepcalc{background:#F1EDF2;color:#49434F;border:1px solid #719EA5;border-radius:16px;padding:clamp(10px,3vw,18px);font-variant-numeric:tabular-nums}
#data-calculator .stepcalc-values{display:grid;grid-template-columns:1fr 1fr 1.2fr;gap:5px;text-align:center;align-items:end}
#data-calculator .stepcalc-values small{font-size:clamp(11px,3.35vw,14px)}
#data-calculator .stepcalc-values div[id]{font-size:clamp(15px,4.4vw,22px);font-weight:600;white-space:nowrap}
#stepcalc-kcal{color:#406A70}
#stepcalc-range{display:block;box-sizing:border-box;width:100%;height:40px;margin:8px 0;accent-color:#719EA5;cursor:pointer}
#stepcalc-range:focus-visible{outline:2px solid #876681;outline-offset:2px}
#data-calculator .stepcalc-info{display:flex;flex-wrap:wrap;justify-content:space-between;gap:2px 14px;font-size:14px}
#stepcalc-stride{display:block;margin-top:4px;color:#716474;font-size:13px}
#portion-title{font-size:clamp(18px,5.8vw,28px)!important;white-space:nowrap;line-height:1.35}
#data-patterns .pattern-card{padding:clamp(12px,4vw,24px)}
#data-patterns .pattern-card summary{overflow-wrap:anywhere}
#data-patterns .bi-variables>summary::before,#data-patterns .bi-variables>summary::after{display:none!important;content:none!important}
#data-patterns .pattern-content{min-width:0}
#data-patterns .pattern-content>.health{min-width:0;margin:0;padding:0}
#data-weight #weightstats{display:none!important}
#data-weight #weightperiod{justify-content:flex-end;gap:clamp(10px,3.5vw,18px)!important;margin:6px 0 8px!important}
#data-weight #weightperiod button{background:transparent!important;border:0!important;border-radius:0!important;padding:4px 1px;color:#716474;font-size:13px;line-height:1.4;font-weight:400;min-width:0}
#data-weight #weightperiod button[aria-selected=true]{color:#876681!important;font-weight:600;text-decoration:underline;text-underline-offset:5px;text-decoration-thickness:2px}
#coach-nutrition .personalcard .personalbody{margin-top:0;padding-top:0}
#coach-instructions .instruction-group[role=tabpanel]{margin-top:0}

#dailytable td:empty::before{content:"—";color:#716474}
#balance-note:empty,#health-history .history-note:empty{display:none}
#health-history{container-name:day-history;container-type:inline-size}
#health-history .history-nav{display:flex;align-items:center;flex-wrap:wrap;gap:3px 18px;margin:6px 0 8px;line-height:1.25}
#health-history .history-picker,#health-history .history-layers{display:flex;align-items:center;gap:7px}
#health-history .history-picker button{box-sizing:border-box;width:34px;height:34px;padding:0;font-size:20px;line-height:1}
#health-history .history-date input{box-sizing:border-box;height:34px;font-size:14px;line-height:1.25}
#health-history .history-layers{column-gap:14px;row-gap:0}
#health-history .history-layers label{display:inline-flex;align-items:center;flex-wrap:nowrap;gap:5px;min-height:32px;white-space:nowrap;cursor:pointer;font-size:14px;color:#49434F}
#health-history .history-layers input{width:15px;height:15px;flex:none;margin:0;cursor:pointer;accent-color:#876681}
#health-history .history-layers input:focus-visible{outline:2px solid #876681;outline-offset:2px}
@container day-history (max-width:460px){
  #health-history .history-nav{column-gap:12px}
  #health-history .history-picker{gap:4px}
  #health-history .history-layers{column-gap:10px}
  #health-history .history-layers label{font-size:13px;min-height:26px}
}
@container day-history (max-width:399px){
  #health-history .history-layers{flex-direction:column;align-items:flex-start}
}
@container day-history (max-width:340px){
  #health-history .history-nav{column-gap:7px}
  #health-history .history-picker{gap:3px}
  #health-history .history-picker button{width:28px}
  #health-history .history-date{flex-direction:column;gap:1px}
  #health-history .history-date input{font-size:13px;padding:2px}
  #health-history .history-weekday{font-size:12px}
}
@container day-history (max-width:269px){
  #health-history .history-nav{column-gap:5px}
  #health-history .history-picker{gap:2px}
  #health-history .history-picker button{width:24px}
  #health-history .history-date input{font-size:12px}
  #health-history .history-layers label{gap:4px;font-size:12px}
}
#health-history .timeline,#health-history .timeline *{-webkit-user-select:none;user-select:none;-webkit-touch-callout:none;-webkit-tap-highlight-color:transparent}
#health-history .timeline{touch-action:pan-y pinch-zoom}
#health-history .timeline svg:focus:not(:focus-visible){outline:none}
#health-history .timeline svg:focus-visible{outline:2px solid #719EA5;outline-offset:2px}
#health-history .history-tip{max-width:min(235px,calc(100% - 10px));line-height:1.28;font-size:12px;padding:5px 8px}
@media(max-width:480px){#health-history .history-tip{font-size:11px;padding:4px 6px}}
`;doc.head.append(timelineStyle);
 for(const p of all('p')){if(p.textContent.trim()==='● Tagesgewicht (Eukalyptus) · gestrichelt: Ziel 68 kg')p.remove();}
 const meta=doc.createElement('meta');meta.name='viewport';meta.content='width=device-width, initial-scale=1';doc.head.prepend(meta);
 // No private data is published; isolated document has no access to the OAuth token.
 const csp=doc.createElement('meta');csp.httpEquiv='Content-Security-Policy';csp.content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'";doc.head.prepend(csp);
 return '<!doctype html>'+doc.documentElement.outerHTML;
}


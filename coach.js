
function renderCoach(db){
 const query=(sql)=>{const a=db.exec(sql)[0];return a?a.values.map(row=>Object.fromEntries(a.columns.map((k,i)=>[k,row[i]]))):[]};
 const snapshot=query('SELECT html FROM original_snapshot LIMIT 1')[0];
 if(!snapshot)throw Error('HTML-Vorlage fehlt');
 const doc=new DOMParser().parseFromString(typeof snapshot.html==='string'?snapshot.html:new TextDecoder().decode(snapshot.html),'text/html');
 const all=(s)=>Array.from(doc.querySelectorAll(s));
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
 fill(doc.querySelector('#dailytable'),query('SELECT * FROM fddb_daily ORDER BY date DESC'),['date','calorie_goal','eaten_kcal','activity_kcal','net_kcal','deviation_kcal','carbs_g','fat_g','protein_g']);
 const tables=all('#memory-fddb table');
 fill(tables.find(t=>t.rows[0]?.cells[3]?.textContent.includes('Lebensmittel')),query('SELECT * FROM meals ORDER BY date DESC,start_time DESC'),['date','start_time','end_time','description','kcal','carbs_g','fat_g','protein_g']);
 fill(tables.find(t=>t.rows[0]?.cells[3]?.textContent==='Aktivität'),query('SELECT * FROM activities ORDER BY date DESC,start_time DESC'),['date','start_time','end_time','description','kcal']);
 fill(doc.querySelector('#medication-screenshot-source table'),query('SELECT * FROM medication_screenshot ORDER BY date DESC,time DESC'),['date','time','medication','dose','unit']);
 const columns=['garmin_timeseries','garmin_daily','medication_history'].map(t=>{
  const cols=query('PRAGMA table_info('+t+')').map(r=>r.name).filter(c=>!['row_id','local_date','original_row_json'].includes(c));
  const rows=query('SELECT * FROM '+t+' ORDER BY '+(t==='garmin_daily'?'date':'timestamp_utc'));
  return [cols,...rows.map(r=>cols.map(c=>val(r[c])))];
 });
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
  if(sc.textContent.includes('async function startHealth()')){
   const before=sc.textContent;
   sc.textContent=before.replace(/const raw=atob\(document.querySelector\('#health-source'\).textContent\);[\s\S]*?health.ingest\(JSON.parse\(await new Response\(stream\).text\(\)\)\);/,"health.ingest(JSON.parse(document.querySelector('#health-source').textContent));").replace("Date.parse(d+'T'+clock+':00+01:00')","health.time(d,clock)");
   // Keep the shared day axis compact and show one local-time tooltip at the cursor on the shared axis.
   const historyPatches=[
  ["    ['bb','Body Battery','','#77969B'],['steps','Schritte','','#668B80'],","    ['bb','Body Battery','','#77969B'],['steps','Schritte','','#668B80'],\n    ['floors','Etagen aufwärts','','#8A779B'],"],
  ["const metric={hr:'heart_rate_bpm',stress:'stress',bb:'body_battery',steps:'steps'};","const metric={hr:'heart_rate_bpm',stress:'stress',bb:'body_battery',steps:'steps',floors:'floors_ascended'};"],
  ["    activity:'M13 3a1.5","    floors:'M2 16h4v-4h4V8h4V4h4 M14 4l4 0 0 4',\n    activity:'M13 3a1.5"],
  ["          const bw=k==='steps'?Math.max(1,x(e.b)-x(e.t)):8;\n          chart+='<rect x=\"'+(x(e.t)+(k==='steps'?0:-bw/2))+'\" y=\"'+y(e.v)+'\" width=\"'+bw+'\" height=\"'+Math.max(1,y1-y(e.v))+'\" fill=\"'+tone+'\"/>';","          const interval=k==='steps'||k==='floors';\n          if(k==='floors'&&(e.v===0||!Number.isFinite(e.b)))continue;\n          const bw=interval?Math.max(1,x(e.b)-x(e.t)):8;\n          chart+='<rect x=\"'+(x(e.t)+(interval?0:-bw/2))+'\" y=\"'+y(e.v)+'\" width=\"'+bw+'\" height=\"'+Math.max(1,y1-y(e.v))+'\" fill=\"'+tone+'\"/>';"],
  ["        steps:()=>H.fmt(H.sum(values),0), activity:()=>duration,","        steps:()=>H.fmt(H.sum(values),0), floors:()=>H.fmt(H.sum(values),1), activity:()=>duration,"],
  ["const cursorLabels={hr:'HR',stress:'Stress',bb:'BB',steps:'Schritte'};","const cursorLabels={hr:'HR',stress:'Stress',bb:'BB',steps:'Schritte',floors:'Etagen ↑'};"],
  ["      if(k==='steps'){\n        return data.filter(e=>contains(e,t)&&Number.isFinite(e.v)).map(e=>reading(e.v));\n      }","      if(k==='steps'||k==='floors'){\n        const hits=data.filter(e=>contains(e,t)&&Number.isFinite(e.v)).map(e=>k==='floors'?'Etagen ↑: '+H.fmt(e.v,1):reading(e.v));\n        if(k==='floors')for(const e of (H.series.get('floors_descended')??[]).filter(e=>contains(e,t)&&Number.isFinite(e.v)))hits.push('Etagen ↓: '+H.fmt(e.v,1));\n        return hits;\n      }"],
  ["      const values=H.finite(data.map(e=>e.v));","      const values=H.finite(data.map(e=>e.v));\n      if(k==='floors'&&!values.length)chart+=label(left+8,y0+42,'Keine Etagenwerte');"],
  [
    "    for(let i=0;i<=6;i++){\n      const xx=x(a+width*i/6);\n      chart+=line(xx,top,xx,bottom,'#B6B4C233');\n    }",
    "    const hourTicks=[{t:a,label:'0'}];\n    for(let t=a+60*H.minute;t<b;t+=60*H.minute){\n      const hour=Number(H.clock.format(t).split(':')[0]);\n      if(hour%2===0&&hourTicks.at(-1).label!==String(hour))hourTicks.push({t,label:String(hour)});\n    }\n    hourTicks.push({t:b,label:'24'});\n    for(const {t} of hourTicks){\n      const xx=x(t);\n      chart+=line(xx,top,xx,bottom,'#B6B4C233');\n    }"
  ],
  [
    "    for(let i=0;i<=6;i++){\n      const t=a+width*i/6;\n      chart+=label(x(t),bottom+13,H.clock.format(t),i===6?'end':i===0?'start':'middle');\n    }",
    "    for(const {t,label:hour} of hourTicks){\n      chart+=label(x(t),bottom+13,hour,'middle');\n    }"
  ],
  [
    "svg.setAttribute('viewBox','0 0 '+W+' '+(bottom+24));",
    "svg.setAttribute('viewBox','0 0 '+W+' '+(bottom+44));"
  ],
  [
    "stroke-dasharray=\"3 3\" hidden/>';\n    const cursor=svg.querySelector('.cursor'), highlight=svg.querySelector('.activity-focus');",
    "stroke-dasharray=\"3 3\" hidden/><g class=\"cursor-time\" role=\"tooltip\" pointer-events=\"none\" hidden><rect x=\"-24\" y=\"'+(bottom+18)+'\" width=\"48\" height=\"21\" rx=\"5\" fill=\"#FEFFFF\" stroke=\"#DCE7E8\"/><text x=\"0\" y=\"'+(bottom+32)+'\" text-anchor=\"middle\" fill=\"#49434F\" font-size=\"12\"></text></g>';\n    const cursor=svg.querySelector('.cursor'), highlight=svg.querySelector('.activity-focus'), cursorTime=svg.querySelector('.cursor-time');"
  ],
  [
    "      cursor.setAttribute('hidden','');",
    "      cursor.setAttribute('hidden','');\n      cursorTime.setAttribute('hidden','');"
  ],
  [
    "      cursor.setAttribute('x2',xx);",
    "      cursor.setAttribute('x2',xx);\n      cursorTime.setAttribute('transform','translate('+xx+' 0)');\n      cursorTime.querySelector('text').textContent=fraction===1?'24:00':H.clock.format(t);\n      cursorTime.removeAttribute('hidden');"
  ],
  [
    "rect.height/(bottom+24)",
    "rect.height/(bottom+44)"
  ],
  [
    "  const svg=root.querySelector('svg'), timeline=root.querySelector('.timeline');",
    "  const svg=root.querySelector('svg'), timeline=root.querySelector('.timeline');\n  // Suppress native text selection and long-press menus only inside this chart.\n  timeline.addEventListener('selectstart',e=>e.preventDefault());\n  timeline.addEventListener('contextmenu',e=>e.preventDefault());"
  ],
  [
    "    svg.onpointermove=pointer;svg.onpointerdown=pointer;",
    "    svg.onpointermove=pointer;\n    svg.onpointerdown=e=>{\n      if(e.pointerType==='touch'){\n        if(!e.isPrimary)return;\n        // Keep vertical scrolling under native touch-action; suppress text selection and accidental focus.\n        if(e.cancelable)e.preventDefault();\n        if(svg.setPointerCapture)svg.setPointerCapture(e.pointerId);\n      }\n      pointer(e);\n    };"
  ]
];
   for(const [from,to] of historyPatches){
    if(sc.textContent.split(from).length!==2)throw Error('Tagesverlauf-Vorlage konnte nicht eindeutig angepasst werden');
    sc.textContent=sc.textContent.replace(from,to);
   }
   patched=sc.textContent!==before;
  }
 }
 if(!patched)throw Error('Gesundheitsskript konnte nicht angepasst werden');

 // Isolated step calculator: only FDDB entries with explicit step counts.
 const candidates=query("SELECT date,description,kcal FROM activities WHERE description LIKE 'Schritte (Health Connect%' ORDER BY date DESC");
 const stepsPerKm=1400;
 let factor=35, factorDate=null;
 for(const r of candidates){
  const m=/^Schritte \(Health Connect,\s*(\d{1,3}(?:\.\d{3})+|\d+)\s*\)$/i.exec(r.description||'');
  if(!m||r.kcal==null||!Number.isFinite(Number(r.kcal))||Number(r.kcal)<=0)continue;
  const steps=Number(m[1].replace(/\./g,''));
  if(steps>0){factor=1000*Number(r.kcal)/steps;factorDate=r.date;break;}
 }
 const nav=doc.querySelector('#coach-data > .subnav'), dataSection=doc.querySelector('#coach-data');
 if(nav&&dataSection&&!doc.getElementById('data-calculator')){
  const tab=doc.createElement('button');tab.type='button';tab.id='data-calculator-tab';tab.setAttribute('role','tab');tab.setAttribute('aria-controls','data-calculator');tab.setAttribute('aria-selected','false');tab.tabIndex=-1;tab.textContent='Simulation';
  const panel=doc.createElement('div');panel.id='data-calculator';panel.className='sheet';panel.hidden=true;panel.setAttribute('role','tabpanel');panel.setAttribute('aria-labelledby',tab.id);
  panel.innerHTML='<div style="background:#F1EDF2;color:#49434F;border:1px solid #719EA5;border-radius:16px;padding:14px"><div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;text-align:center"><div><small>Strecke</small><div id="stepcalc-km" style="font-size:1.3em;font-weight:600"></div></div><div><small>Schritte</small><div id="stepcalc-steps" style="font-size:1.3em;font-weight:600"></div></div><div><small>Kalorien</small><div id="stepcalc-kcal" style="font-size:1.3em;font-weight:600"></div></div></div><input id="stepcalc-range" type="range" min="0" max="24" step="0.2" value="10" aria-label="Geplante Strecke in Kilometern" style="width:100%;margin:18px 0;accent-color:#719EA5"><small id="stepcalc-source"></small></div>';
  panel.querySelector('#stepcalc-source').textContent='Kalorienfaktor: '+factor.toLocaleString('de-DE',{maximumFractionDigits:1})+' kcal / 1.000 Schritte · '+(factorDate?'FDDB '+factorDate:'Rückfallwert')+' · Schritte/km: '+stepsPerKm.toLocaleString('de-DE')+' · Schrittlänge: '+(100000/stepsPerKm).toLocaleString('de-DE',{maximumFractionDigits:1})+' cm';
  nav.append(tab);dataSection.append(panel);
  const calculatorScript=doc.createElement('script');
  calculatorScript.textContent='(()=>{const slider=document.getElementById("stepcalc-range"),f='+JSON.stringify(factor)+';const fmt=(n,d=0)=>n.toLocaleString("de-DE",{maximumFractionDigits:d});function update(){const km=Number(slider.value),steps=Math.round(km*'+JSON.stringify(stepsPerKm)+');document.getElementById("stepcalc-km").textContent=fmt(km,1)+" km";document.getElementById("stepcalc-steps").textContent=fmt(steps);document.getElementById("stepcalc-kcal").textContent=fmt(Math.round(steps*f/1000))+" kcal";}slider.addEventListener("input",update);update();})();';
  doc.body.append(calculatorScript);
 }
 // Scoped touch interaction styles; keyboard focus stays visible.
 const timelineStyle=doc.createElement('style');timelineStyle.textContent="#health-history .timeline,#health-history .timeline *{-webkit-user-select:none;user-select:none;-webkit-touch-callout:none;-webkit-tap-highlight-color:transparent}\n#health-history .timeline{touch-action:pan-y pinch-zoom}\n#health-history .timeline svg:focus:not(:focus-visible),#health-history .timeline .track-icon:focus:not(:focus-visible){outline:none}\n#health-history .timeline svg:focus-visible{outline:2px solid #719EA5;outline-offset:2px}";doc.head.append(timelineStyle);
 for(const p of all('p')){if(p.textContent.trim()==='● Tagesgewicht (Eukalyptus) · gestrichelt: Ziel 68 kg')p.remove();}
 const meta=doc.createElement('meta');meta.name='viewport';meta.content='width=device-width, initial-scale=1';doc.head.prepend(meta);
 // No private data is published; isolated document has no access to the OAuth token.
 const csp=doc.createElement('meta');csp.httpEquiv='Content-Security-Policy';csp.content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'";doc.head.prepend(csp);
 return '<!doctype html>'+doc.documentElement.outerHTML;
}

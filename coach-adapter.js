
/* Private data stays in browser memory. The public repository contains only this adapter. */
async function renderCoach(db, frame) {
 const query=(sql)=>db.exec(sql)[0]||{columns:[],values:[]};
 const records=sql=>{const r=query(sql);return r.values.map(a=>Object.fromEntries(r.columns.map((k,i)=>[k,a[i]])));};
 const first=query('SELECT html FROM original_snapshot WHERE id=1').values[0];
 if(!first)throw Error('Originaldesign fehlt in der Datenbank.');
 const doc=new DOMParser().parseFromString(new TextDecoder().decode(first[0]),'text/html');
 const hex=async s=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))),b=>b.toString(16).padStart(2,'0')).join('');
 const expected=['a0b6a314f1ca1a90500a7b65e66488ab1a4bdfde99e8345e6b70d29ee4befadd','ddc76b8e0e4f3790647efdd46e7d5833d262bf469a2d6a18745714da264aa774','bf9358d2f76ff688f9d7f39e8d630c16b85257ca5bd0994ffdd6173577752407'];
 const originals=[...doc.querySelectorAll('script:not([id])')].map(e=>e.textContent);
 if(originals.length!==3)throw Error('Unerwartete Skriptstruktur im Originaldesign.');
 for(let i=0;i<3;i++)if(await hex(originals[i])!==expected[i])throw Error('Originalskript geändert: Sicherheitsprüfung fehlgeschlagen.');
 // Remove all original scripts, network-capable elements and inline event handlers.
 function clean(root){
   root.querySelectorAll('script,iframe,object,embed,base,link,meta[http-equiv],form,video,audio,source').forEach(e=>e.remove());
   root.querySelectorAll('*').forEach(e=>{
     for(const a of [...e.attributes]){
       if(/^on/i.test(a.name)||['srcdoc','action','formaction','ping','srcset'].includes(a.name.toLowerCase()))e.removeAttribute(a.name);
       if(['href','src','xlink:href'].includes(a.name.toLowerCase())&&!(/^#[\w-]*$/.test(a.value)||(/^data:image\/(?:png|jpeg|webp|gif);base64,/i.test(a.value)&&e.tagName==='IMG')))e.removeAttribute(a.name);
     }
   });
 }
 clean(doc);
 const q=s=>doc.querySelector(s);
 const fill=(table,sql,notes=false)=>{
   if(!table)throw Error('Quelltabelle fehlt in der Vorlage.');
   const head=table.rows[0].cloneNode(true);table.replaceChildren();
   const h=doc.createElement('thead');h.append(head);table.append(h);
   const body=doc.createElement('tbody');table.append(body);
   for(const a of query(sql).values){
     const row=doc.createElement('tr');row.className='day-'+((Math.floor(Date.parse(a[0])/86400000)%2+2)%2);
     if(notes&&a.at(-1))row.dataset.scaleNote=a.at(-1);
     for(const v of notes?a.slice(0,-1):a){const td=doc.createElement('td');td.textContent=v??'';row.append(td);}
     body.append(row);
   }
 };
 fill(q('#weighttable'),'SELECT date,weight_kg,scale_note FROM weight ORDER BY date DESC',true);
 fill(q('#cycletable'),'SELECT menstruation_start,menstruation_end,pms_start_observed FROM cycle ORDER BY menstruation_start DESC');
 fill(q('#dailytable'),'SELECT date,calorie_goal,eaten_kcal,activity_kcal,net_kcal,deviation_kcal,carbs_g,fat_g,protein_g FROM fddb_daily ORDER BY date DESC');
 const fd=[...doc.querySelectorAll('#memory-fddb table')];
 fill(fd.find(t=>t.rows[0].cells[3]?.textContent.includes('Lebensmittel')),'SELECT date,start_time,end_time,description,kcal,carbs_g,fat_g,protein_g FROM meals ORDER BY date DESC,start_time DESC,id DESC');
 fill(fd.find(t=>t.rows[0].cells[3]?.textContent.trim()==='Aktivität'),'SELECT date,start_time,end_time,description,kcal FROM activities ORDER BY date DESC,start_time DESC,id DESC');
 fill(q('#medication-screenshot-source table'),'SELECT date,time,medication,dose,unit FROM medication_screenshot ORDER BY date DESC,time DESC,id DESC');
 const content=records('SELECT * FROM coaching_content ORDER BY position,id');
 const main=name=>q('section[aria-label="'+name+'"]');
 const make=(r)=>{
   const temp=doc.createElement('template');temp.innerHTML=r.original_html||'';
   clean(temp.content);
   let node=temp.content.firstElementChild;
   const wanted=r.category==='Erfolge'?'ARTICLE':(r.title==='Einleitung'&&r.subgroup==='memory-conversations'?'P':'DETAILS');
   // Use original markup for migrated cards; newly authored records can use plain body_text.
   if(!node||node.tagName!==wanted){
     node=doc.createElement(wanted.toLowerCase());
     if(wanted==='DETAILS'){const s=doc.createElement('summary');s.textContent=r.title||r.date||'Eintrag';node.append(s);}
     if(wanted==='ARTICLE'){const h=doc.createElement('h3');h.textContent=r.date||r.title||'Erfolg';node.append(h);}
     const b=doc.createElement('div');b.className='source';b.textContent=r.body_text||'';node.append(b);
   }
   if(wanted==='DETAILS'&&r.title){const s=node.querySelector('summary');if(s&&s.textContent.trim()!==r.title)s.textContent=r.title;}
   return node;
 };
 const dated=(a,b)=>String(b.date||'').localeCompare(String(a.date||''))||a.position-b.position||b.id-a.id;
 for(const name of ['Selbsthilfe','Ernährung','Erfolge','Erkenntnisse']){
   const list=content.filter(r=>r.category===name);if(name==='Erfolge')list.sort(dated);
   main(name).replaceChildren(...list.map(make));
 }
 for(const id of ['memory-conversations','memory-situations','memory-development','inspiration-vision']){
   const list=content.filter(r=>r.subgroup===id);
   if(id==='memory-conversations')list.sort((a,b)=>Number(!!b.date)-Number(!!a.date)===0?dated(a,b):Number(!!a.date)-Number(!!b.date));
   q('#'+id).replaceChildren(...list.map(make));
 }
 const groups=new Map();
 for(const r of content.filter(r=>r.category==='Anweisungen')){
   const name=r.subgroup||'Weitere Anweisungen';
   if(!groups.has(name)){const d=doc.createElement('div');d.className='instruction-group';d.setAttribute('role','group');const h=doc.createElement('h3');h.textContent=name;d.append(h);groups.set(name,d);}
   groups.get(name).append(make(r));
 }
 main('Anweisungen').replaceChildren(...groups.values());
 // Refresh private images from the media table, preserving the original gallery design.
 const media=records('SELECT title,mime_type,content FROM media ORDER BY position,id');
 const gallery=q('#inspiration-images');
 const b64=bytes=>{let s='';for(let i=0;i<bytes.length;i+=8192)s+=String.fromCharCode(...bytes.subarray(i,i+8192));return btoa(s);};
 if(gallery){
   const old=[...gallery.querySelectorAll('img')];let i=0;
   for(const m of media){
     if(!/^image\/(?:png|jpeg|webp|gif)$/.test(m.mime_type))continue;
     const img=old[i]||doc.createElement('img');img.src='data:'+m.mime_type+';base64,'+b64(m.content);img.alt=m.title||'Inspiration';
     if(!old[i])gallery.append(img);i++;
   }
   old.slice(i).forEach(e=>e.remove());
 }
 const pack=(sql)=>{const a=query(sql);return [a.columns,...a.values.map(row=>row.map(v=>v==null?'':String(v)))];};
 const data=[
 pack('SELECT timestamp_utc,timestamp_local,metric,value,status,raw_code,interval_end_utc,interval_end_local FROM garmin_timeseries ORDER BY timestamp_utc,metric'),
 pack('SELECT date,partial_day,resting_hr_bpm,steps_interval_sum,sleep_seconds,sleep_stress,deep_sleep_seconds,light_sleep_seconds,rem_sleep_seconds,awake_seconds,sleep_start_utc,sleep_start_local,sleep_end_utc,sleep_end_local,steps_daily,stress_daily,calories_total,calories_active,calories_resting,bb_charged,bb_drained FROM garmin_daily ORDER BY date'),
 pack('SELECT timestamp_utc,timestamp_local,medication,dose,unit,notes,source FROM medication_history ORDER BY timestamp_utc,row_id')];
 const raw=JSON.stringify(data);const compressed=new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
 const source=doc.createElement('script');source.type='application/octet-stream';source.id='health-source';source.textContent=b64(compressed);doc.body.append(source);
 // Preserve original calculations, while sourcing numerical configuration from SQLite.
 const settings=Object.fromEntries(records('SELECT key,value_json FROM settings').map(r=>[r.key,JSON.parse(r.value_json)]));
 const conf={};
 for(const k of ['startWeight','goal','weeks','deficit','energy','butter','pms','mens']){if(typeof settings[k]!=='number'||!Number.isFinite(settings[k])||settings[k]<=0)throw Error('Ungültige Einstellung: '+k);conf[k]=settings[k];}
 if(!/^\d{4}-\d{2}-\d{2}$/.test(settings.start))throw Error('Startdatum ungültig.');
 conf.start=settings.start;conf.zone='Europe/Berlin';
 originals[0]=originals[0].replace(/^const FC=\{[^}]+\};/,'const FC='+JSON.stringify(conf)+';');
 // Handle daylight saving time in the existing medication timeline.
 originals[1]=originals[1].replace("Date.parse(d+'T'+clock+':00+01:00')","health.time(d,clock)");
 const nonce=Array.from(crypto.getRandomValues(new Uint8Array(24)),b=>b.toString(16).padStart(2,'0')).join('');
 const csp=doc.createElement('meta');csp.httpEquiv='Content-Security-Policy';csp.content="default-src 'none'; script-src 'nonce-"+nonce+"'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'";doc.head.prepend(csp);
 const vp=doc.createElement('meta');vp.name='viewport';vp.content='width=device-width, initial-scale=1';doc.head.append(vp);
 const css=doc.createElement('style');css.textContent='html,body{background:#fff;color:#49434F}body{padding:8px;overflow-x:hidden}';doc.head.append(css);
 for(const code of originals){const script=doc.createElement('script');script.setAttribute('nonce',nonce);script.textContent=code;doc.body.append(script);}
 frame.setAttribute('sandbox','allow-scripts');
 frame.srcdoc='<!doctype html>'+doc.documentElement.outerHTML;
 frame.hidden=false;
}

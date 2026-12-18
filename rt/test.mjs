import { createClient } from '@supabase/supabase-js';
const url='https://jdtznuurfjgqhxcffpmn.supabase.co', key='eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImpkdHpudXVyZmpncWh4Y2ZmcG1uIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc0Mjg4NDMsImV4cCI6MjExMzAwNDg0M30.5L5nBrjLweVIDAD4uwfoVunDbUjR3SSYGPUmXVIfpRA';
const a=createClient(url,key), b=createClient(url,key);
const ca=a.channel('vbgo-test',{config:{broadcast:{self:false}}}), cb=b.channel('vbgo-test',{config:{broadcast:{self:false}}});
let got=0; cb.on('broadcast',{event:'m'},(e)=>{got++; console.log('RECEIVED',JSON.stringify(e.payload));});
await new Promise(r=>cb.subscribe(s=>{console.log('b',s); if(s==='SUBSCRIBED') r();}));
await new Promise(r=>ca.subscribe(s=>{console.log('a',s); if(s==='SUBSCRIBED') r();}));
for(let i=0;i<5;i++){ await ca.send({type:'broadcast',event:'m',payload:{i}}); await new Promise(r=>setTimeout(r,200)); }
await new Promise(r=>setTimeout(r,1500)); console.log('TOTAL',got); process.exit(0);

import {authorizeTool,assistantTurn} from "../src/groq-agent.js";

const session=()=>({tenant:"tenant-a",user_id:"user-a",role:"ADMIN"});
const propose=async()=>({tool_calls:[{id:"one",function:{name:"addService",arguments:JSON.stringify({name:"Exterior",default_duration_min:30})}}]});

test("rechaza operaciones fuera del rol, rutas arbitrarias y parámetros extra",()=>{
  for(const [name,args] of [["users",{}],["sql",{query:"SELECT 1"}],["bookings",{tenant_id:"otro"}],["pay",{bookingId:"../otra-ruta"}]]){
    expect(()=>authorizeTool("CLIENT",name,args)).toThrow();
  }
});
test("la escritura requiere confirmación explícita y se consume una sola vez",async()=>{
  const s=session(),calls=[];
  const call=async name=>{calls.push(name);return {};};
  expect(await assistantTurn(s,"agrega exterior",call,propose)).toContain("CONFIRMAR");
  expect(calls).toEqual(["tenant"]);
  await assistantTurn(s,"CONFIRMAR",call,propose);
  await assistantTurn(s,"CONFIRMAR",call,propose);
  expect(calls.filter(n=>n==="addService")).toHaveLength(1);
});
test("una propuesta pierde validez cuando cambia el rol",async()=>{
  const s=session(),calls=[];
  const call=async name=>{calls.push(name);return {};};
  await assistantTurn(s,"agrega exterior",call,propose);
  s.role="CLIENT";
  expect(await assistantTurn(s,"CONFIRMAR",call,propose)).toContain("No hay");
  expect(calls).not.toContain("addService");
});

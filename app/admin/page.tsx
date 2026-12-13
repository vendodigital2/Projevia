"use client";

import {useEffect,useMemo,useState} from "react";
import {createClient} from "@supabase/supabase-js";
import {FileUp,LayoutDashboard,LogOut,PackagePlus,Users,Wallet,Trash2,Edit3,RefreshCw,CalendarDays,ShoppingBag} from "lucide-react";

const db=createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!,process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!);
type Product={id:string;title:string;slug:string;short_description:string;description:string|null;price_xof:number;status:string;pdf_path:string|null;thumbnail_path:string|null;created_at:string};
type Sale={id:string;amount_xof:number;status:string;created_at:string;paid_at:string|null;user_id:string};
type Period="30d"|"12m"|"all";
const money=(n:number)=>new Intl.NumberFormat("fr-FR").format(n)+" FCFA";

export default function Admin(){
 const [allowed,setAllowed]=useState(false),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false);
 const [products,setProducts]=useState<Product[]>([]),[users,setUsers]=useState(0),[sales,setSales]=useState<Sale[]>([]);
 const [period,setPeriod]=useState<Period>("30d"),[title,setTitle]=useState(""),[slug,setSlug]=useState(""),[short,setShort]=useState(""),[description,setDescription]=useState(""),[price,setPrice]=useState("");
 const [pdf,setPdf]=useState<File|null>(null),[thumb,setThumb]=useState<File|null>(null),[editing,setEditing]=useState<string|null>(null),[notice,setNotice]=useState(""),[email,setEmail]=useState("");

 async function refresh(){
  setLoading(true);
  const {data:{user},error:authError}=await db.auth.getUser();
  if(authError||!user){window.location.replace("/connexion?next=%2Fadmin");return;}
  setEmail(user.email||"");
  const {data:profile,error:profileError}=await db.from("profiles").select("role").eq("id",user.id).single();
  if(profileError||profile?.role!=="admin"){setNotice("Accès réservé au compte administrateur.");setLoading(false);return;}
  setAllowed(true);
  const [p,u,s]=await Promise.all([
   db.from("products").select("id,title,slug,short_description,description,price_xof,status,pdf_path,thumbnail_path,created_at").order("created_at",{ascending:false}),
   db.from("profiles").select("id",{count:"exact",head:true}),
   db.from("purchases").select("id,amount_xof,status,created_at,paid_at,user_id").eq("status","paid").order("paid_at",{ascending:false})
  ]);
  if(p.error||u.error||s.error){setNotice(p.error?.message||u.error?.message||s.error?.message||"Chargement impossible.");}
  setProducts((p.data||[]) as Product[]);setUsers(u.count||0);setSales((s.data||[]) as Sale[]);setLoading(false);
 }
 useEffect(()=>{void refresh();},[]);

 const metrics=useMemo(()=>{
  const now=Date.now(),cutoff=period==="30d"?now-30*86400000:period==="12m"?now-365*86400000:0;
  const filtered=sales.filter(s=>new Date(s.paid_at||s.created_at).getTime()>=cutoff);
  return {count:filtered.length,revenue:filtered.reduce((sum,s)=>sum+Number(s.amount_xof||0),0),total:sales.reduce((sum,s)=>sum+Number(s.amount_xof||0),0)};
 },[sales,period]);

 function resetForm(){setEditing(null);setTitle("");setSlug("");setShort("");setDescription("");setPrice("");setPdf(null);setThumb(null);}
 function editProduct(p:Product){setEditing(p.id);setTitle(p.title);setSlug(p.slug);setShort(p.short_description);setDescription(p.description||"");setPrice(String(p.price_xof));setPdf(null);setThumb(null);window.scrollTo({top:0,behavior:"smooth"});}
 async function publish(e:React.FormEvent){
  e.preventDefault();setBusy(true);setNotice("");
  try{
   let pdfPath:string|undefined,thumbPath:string|undefined;
   if(pdf){pdfPath="documents/"+crypto.randomUUID()+"-"+pdf.name;const {error}=await db.storage.from("product-assets").upload(pdfPath,pdf,{contentType:"application/pdf"});if(error)throw error;}
   if(thumb){thumbPath="thumbnails/"+crypto.randomUUID()+"-"+thumb.name;const {error}=await db.storage.from("product-assets").upload(thumbPath,thumb);if(error)throw error;}
   const values={title,slug,short_description:short,description,price_xof:Number(price),status:"published",...(pdfPath?{pdf_path:pdfPath}:{}),...(thumbPath?{thumbnail_path:thumbPath}:{})};
   const result=editing?await db.from("products").update(values).eq("id",editing):await db.from("products").insert({...values,pdf_path:pdfPath||null,thumbnail_path:thumbPath||null});
   if(result.error)throw result.error;
   setNotice(editing?"Concept modifié avec succès.":"Concept publié avec succès.");resetForm();await refresh();
  }catch(e){setNotice(e instanceof Error?e.message:"Opération impossible.");}finally{setBusy(false);}
 }
 async function deleteProduct(p:Product){
  if(!window.confirm("Supprimer définitivement « "+p.title+" » du catalogue ?"))return;
  setBusy(true);const {error}=await db.from("products").delete().eq("id",p.id);setNotice(error?error.message:"Concept supprimé.");if(!error)await refresh();setBusy(false);
 }
 async function logout(){await db.auth.signOut();window.location.replace("/");}
 if(loading)return <main className="dashboard shell">Chargement du tableau de bord…</main>;
 if(!allowed)return <main className="dashboard shell"><a className="wordmark" href="/espace">PROJEVIA<span>.</span></a><div className="empty"><h2>Accès administrateur</h2><p>{notice}</p><a href="/espace" className="button">Retour à mon espace</a></div></main>;
 return <main className="dashboard shell">
  <header className="topbar"><a className="wordmark" href="/espace">PROJEVIA<span>.</span></a><div className="navright"><span className="account-identity">{email}</span><button className="button" onClick={logout}><LogOut size={14}/> Déconnexion</button></div></header>
  <div className="dash-head"><div className="eyebrow">ADMINISTRATION</div><h1>Tableau de bord</h1><p>Gérez vos publications et suivez les performances de PROJEVIA.</p></div>
  <div className="admin-panel" style={{marginBottom:20,display:"flex",gap:12,alignItems:"center",justifyContent:"space-between",flexWrap:"wrap"}}>
   <div><strong>Période du chiffre d’affaires</strong><p style={{margin:"5px 0 0",opacity:.7}}>Les ventes sont comptabilisées uniquement après paiement confirmé.</p></div>
   <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>{([{v:"30d",l:"30 derniers jours"},{v:"12m",l:"12 derniers mois"},{v:"all",l:"Depuis le début"}] as const).map(x=><button key={x.v} className={"button "+(period===x.v?"primary":"")} onClick={()=>setPeriod(x.v)}>{x.l}</button>)}</div>
  </div>
  <div className="stats">
   <div><Users/><small>PERSONNES INSCRITES</small><strong>{users}</strong></div>
   <div><PackagePlus/><small>CONCEPTS AU CATALOGUE</small><strong>{products.length}</strong></div>
   <div><ShoppingBag/><small>VENTES PAYÉES · PÉRIODE</small><strong>{metrics.count}</strong></div>
   <div><Wallet/><small>CHIFFRE D’AFFAIRES · PÉRIODE</small><strong>{money(metrics.revenue)}</strong></div>
  </div>
  <div className="admin-panel" style={{marginBottom:24,display:"flex",gap:12,alignItems:"center",justifyContent:"space-between",flexWrap:"wrap"}}>
   <div><small>CHIFFRE D’AFFAIRES TOTAL DEPUIS LE LANCEMENT</small><h2 style={{margin:"6px 0"}}>{money(metrics.total)}</h2><span>{sales.length} vente(s) confirmée(s) au total</span></div>
   <button className="button" onClick={()=>void refresh()}><RefreshCw size={15}/> Actualiser les données</button>
  </div>
  {notice&&<p className="message">{notice}</p>}
  <section className="admin-grid">
   <div className="admin-panel"><h2>{editing?"Modifier le concept":"Publier un nouveau concept"}</h2>
    <form onSubmit={publish}>
     <label className="field">Titre<input value={title} onChange={e=>setTitle(e.target.value)} required/></label>
     <label className="field">Identifiant URL<input value={slug} onChange={e=>setSlug(e.target.value)} required placeholder="mon-concept"/></label>
     <label className="field">Résumé<input value={short} onChange={e=>setShort(e.target.value)} required/></label>
     <label className="field">Description<textarea value={description} onChange={e=>setDescription(e.target.value)} rows={5}/></label>
     <label className="field">Prix (FCFA)<input type="number" min="0" step="1" value={price} onChange={e=>setPrice(e.target.value)} required/></label>
     <label className="field">Miniature {editing&&"(facultatif pour conserver l'actuelle)"}<input type="file" accept="image/png,image/jpeg,image/webp" onChange={e=>setThumb(e.target.files?.[0]||null)}/></label>
     <label className="field">Cahier des charges PDF {editing&&"(facultatif pour conserver l'actuel)"}<input type="file" accept="application/pdf" onChange={e=>setPdf(e.target.files?.[0]||null)}/></label>
     <button className="button primary full" disabled={busy}><FileUp size={15}/>{busy?(editing?"Enregistrement…":"Publication…"):(editing?"Enregistrer les modifications":"Publier le concept")}</button>
     {editing&&<button type="button" className="button full" style={{marginTop:8}} onClick={resetForm}>Annuler la modification</button>}
    </form>
   </div>
   <div className="admin-panel"><h2>Catalogue et gestion des publications</h2>
    {products.length===0?<p>Aucun concept publié pour le moment.</p>:products.map(p=><div className="admin-product" key={p.id}>
     <span><strong>{p.title}</strong><small>{money(Number(p.price_xof))} · {p.status==="published"?"Publié":"Brouillon"}</small></span>
     <span style={{display:"flex",gap:6,alignItems:"center"}}><button className="button" title="Modifier" aria-label={"Modifier "+p.title} onClick={()=>editProduct(p)}><Edit3 size={14}/></button><button className="button" title="Supprimer" aria-label={"Supprimer "+p.title} disabled={busy} onClick={()=>void deleteProduct(p)}><Trash2 size={14}/></button></span>
    </div>)}
   </div>
  </section>
  <section className="admin-panel" style={{marginTop:24}}><h2><CalendarDays size={18}/> Dernières ventes confirmées</h2>
   {sales.length===0?<p>Aucune vente confirmée pour le moment. Les chiffres augmenteront après la mise en service des paiements.</p>:sales.slice(0,20).map(s=><div className="admin-product" key={s.id}><span>Vente · {new Date(s.paid_at||s.created_at).toLocaleDateString("fr-FR")}<small>Référence : {s.id.slice(0,8)}…</small></span><strong>{money(Number(s.amount_xof))}</strong></div>)}
  </section>
 </main>;
}

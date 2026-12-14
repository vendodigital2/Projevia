"use client";

import {useEffect,useMemo,useState} from "react";
import {createClient} from "@supabase/supabase-js";
import {FileUp,LayoutDashboard,LogOut,PackagePlus,Users,Wallet,Trash2,Edit3,RefreshCw,CalendarDays,ShoppingBag} from "lucide-react";

const db=createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!,process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!);
type Product={id:string;title:string;slug:string;short_description:string;description:string|null;price_xof:number;status:string;pdf_path:string|null;pdf_path_2:string|null;thumbnail_path:string|null;created_at:string};
type Sale={id:string;amount_xof:number;status:string;created_at:string;paid_at:string|null;user_id:string};
type Period="30d"|"12m"|"all";
const money=(n:number)=>new Intl.NumberFormat("fr-FR").format(n)+" FCFA";

export default function Admin(){
 const [allowed,setAllowed]=useState(false),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false);
 const [products,setProducts]=useState<Product[]>([]),[users,setUsers]=useState(0),[sales,setSales]=useState<Sale[]>([]);
 const [period,setPeriod]=useState<Period>("30d"),[title,setTitle]=useState(""),[slug,setSlug]=useState(""),[short,setShort]=useState(""),[description,setDescription]=useState(""),[price,setPrice]=useState("");
 const [pdf1,setPdf1]=useState<File|null>(null),[pdf2,setPdf2]=useState<File|null>(null),[thumb,setThumb]=useState<File|null>(null),[existingPdf1,setExistingPdf1]=useState<string|null>(null),[existingPdf2,setExistingPdf2]=useState<string|null>(null),[existingThumb,setExistingThumb]=useState<string|null>(null),[editing,setEditing]=useState<string|null>(null),[notice,setNotice]=useState(""),[email,setEmail]=useState("");

 async function refresh(){
  setLoading(true);
  const {data:{user},error:authError}=await db.auth.getUser();
  if(authError||!user){window.location.replace("/connexion?next=%2Fadmin");return;}
  setEmail(user.email||"");
  const {data:profile,error:profileError}=await db.from("profiles").select("role").eq("id",user.id).single();
  if(profileError||profile?.role!=="admin"){setNotice("Accès réservé au compte administrateur.");setLoading(false);return;}
  setAllowed(true);
  const [p,u,s]=await Promise.all([
   db.from("products").select("id,title,slug,short_description,description,price_xof,status,pdf_path,pdf_path_2,thumbnail_path,created_at").order("created_at",{ascending:false}),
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

 function resetForm(){setEditing(null);setTitle("");setSlug("");setShort("");setDescription("");setPrice("");setPdf1(null);setPdf2(null);setThumb(null);setExistingPdf1(null);setExistingPdf2(null);setExistingThumb(null);}
 function editProduct(p:Product){setEditing(p.id);setTitle(p.title);setSlug(p.slug);setShort(p.short_description);setDescription(p.description||"");setPrice(String(p.price_xof));setPdf1(null);setPdf2(null);setThumb(null);setExistingPdf1(p.pdf_path);setExistingPdf2(p.pdf_path_2);setExistingThumb(p.thumbnail_path);window.scrollTo({top:0,behavior:"smooth"});}
 async function publish(e:React.FormEvent){
  e.preventDefault();setBusy(true);setNotice("");
  try{
   if(!title.trim()||!description.trim()||!price||Number(price)<0)throw new Error("Renseignez le titre, la description et le prix.");
   if(!editing&&(!pdf1||!pdf2||!thumb))throw new Error("Pour publier, ajoutez exactement deux PDF et une miniature.");
   if((pdf1&&pdf1.type!=="application/pdf")||(pdf2&&pdf2.type!=="application/pdf"))throw new Error("Les deux documents doivent être au format PDF.");
   if((!pdf1&&!existingPdf1)||(!pdf2&&!existingPdf2)||(!thumb&&!existingThumb))throw new Error("Les deux PDF et la miniature sont obligatoires.");
   const upload=async(file:File,folder:string)=>{const path=folder+"/"+crypto.randomUUID()+"-"+file.name;const {error}=await db.storage.from("product-assets").upload(path,file,{contentType:file.type});if(error)throw error;return path;};
   const pdfPath=pdf1?await upload(pdf1,"documents"):existingPdf1!;
   const pdfPath2=pdf2?await upload(pdf2,"documents"):existingPdf2!;
   const thumbPath=thumb?await upload(thumb,"thumbnails"):existingThumb!;
   const generatedSlug=title.trim().toLowerCase().normalize("NFD").replace(/[\\u0300-\\u036f]/g,"").replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"");
   const values={title:title.trim(),slug:generatedSlug,short_description:description.trim(),description:description.trim(),price_xof:Number(price),status:"published",pdf_path:pdfPath,pdf_path_2:pdfPath2,thumbnail_path:thumbPath};
   const result=editing?await db.from("products").update(values).eq("id",editing):await db.from("products").insert(values);
   if(result.error)throw result.error;
   setNotice(editing?"Publication mise à jour.":"Application publiée avec ses deux PDF.");resetForm();await refresh();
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
     <label className="field">Titre de l’application<input value={title} onChange={e=>setTitle(e.target.value)} required/></label>
     <label className="field">Description de l’application<textarea value={description} onChange={e=>setDescription(e.target.value)} rows={6} required placeholder="Présentez le concept, son utilité et son fonctionnement."/></label>
     <label className="field">Prix de vente (FCFA)<input type="number" min="0" step="1" value={price} onChange={e=>setPrice(e.target.value)} required/></label>
     <label className="field">PDF 1 {!editing&&"— obligatoire"}<input type="file" accept="application/pdf,.pdf" onChange={e=>setPdf1(e.target.files?.[0]||null)} required={!editing&&!existingPdf1}/>{editing&&existingPdf1&&<small>Document déjà enregistré — choisissez un fichier pour le remplacer.</small>}</label>
     <label className="field">PDF 2 {!editing&&"— obligatoire"}<input type="file" accept="application/pdf,.pdf" onChange={e=>setPdf2(e.target.files?.[0]||null)} required={!editing&&!existingPdf2}/>{editing&&existingPdf2&&<small>Document déjà enregistré — choisissez un fichier pour le remplacer.</small>}</label>
     <label className="field">Miniature {!editing&&"— obligatoire"}<input type="file" accept="image/png,image/jpeg,image/webp" onChange={e=>setThumb(e.target.files?.[0]||null)} required={!editing&&!existingThumb}/>{editing&&existingThumb&&<small>Miniature déjà enregistrée — choisissez une image pour la remplacer.</small>}</label>
     <button className="button primary full" disabled={busy}><FileUp size={15}/>{busy?(editing?"Enregistrement…":"Publication…"):(editing?"Enregistrer les modifications":"Publier l’application")}</button>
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

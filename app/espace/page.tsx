"use client";

import {useEffect,useState} from "react";
import {createClient} from "@supabase/supabase-js";
import {BookOpen,Download,LogOut,PackageOpen,ShieldCheck,ShoppingBag,Store,UserRound,ArrowRight,LockKeyhole} from "lucide-react";

const db=createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!,process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!);
type Product={id:string;title:string;slug:string;short_description:string;description:string;price_xof:number;thumbnail_path:string|null;thumbnail_url?:string|null};
type Purchase={id:string;status:string;amount_xof:number;created_at:string;products:{title:string;short_description:string}|null};

const money=(value:number)=>new Intl.NumberFormat("fr-FR").format(value)+" FCFA";

export default function Espace(){
 const [tab,setTab]=useState<"catalogue"|"achats">("catalogue");
 const [products,setProducts]=useState<Product[]>([]);
 const [rows,setRows]=useState<Purchase[]>([]);
 const [email,setEmail]=useState("");
 const [fullName,setFullName]=useState("");
 const [isAdmin,setIsAdmin]=useState(false);
 const [loading,setLoading]=useState(true);
 const [notice,setNotice]=useState("");
 const [expanded,setExpanded]=useState<string[]>([]);
 const [error,setError]=useState("");
 const [purchasing,setPurchasing]=useState<string|null>(null);

 useEffect(()=>{
  const params=new URLSearchParams(window.location.search);
  if(params.get("tab")==="achats")setTab("achats");
  let active=true;
  (async()=>{
   const {data:{user},error:authError}=await db.auth.getUser();
   if(!active)return;
   if(authError||!user){window.location.replace("/connexion?next=%2Fespace%3Ftab%3Dcatalogue");return;}
   setEmail(user.email||"");
   setFullName(user.user_metadata?.full_name||"");
   const {data:profile}=await db.from("profiles").select("role").eq("id",user.id).single();
   if(profile?.role==="admin")setIsAdmin(true);

   // SasPay only redirects after successful hosted checkout. Verify the exact
   // pending purchase server-side before displaying any download action.
   if(params.get("payment")==="return"){
    const purchaseId=params.get("purchase_id")||"";
    const {data:{session}}=await db.auth.getSession();
    if(purchaseId && session?.access_token){
     let finalStatus="PENDING";
     for(let attempt=0;attempt<6 && active;attempt++){
      const verifyResponse=await fetch("/api/saspay/confirm",{
       method:"POST",
       headers:{"Content-Type":"application/json","Authorization":`Bearer ${session.access_token}`},
       body:JSON.stringify({purchaseId})
      });
      const verifyResult=await verifyResponse.json().catch(()=>null);
      if(!verifyResponse.ok){
       setError(verifyResult?.error||"Impossible de vérifier le paiement auprès de SasPay.");
       break;
      }
      finalStatus=verifyResult?.status||"PENDING";
      if(finalStatus==="SUCCESS"){setNotice("Paiement confirmé. Vos deux PDF sont maintenant disponibles dans Mes achats.");break;}
      if(finalStatus==="FAILED"){setNotice("Le paiement a échoué. Aucun fichier n'a été débloqué.");break;}
      if(attempt<5)await new Promise(resolve=>setTimeout(resolve,2500));
     }
     if(finalStatus==="PENDING")setNotice("Paiement en cours de confirmation. Revenez dans Mes achats dans quelques instants ; aucun fichier ne sera débloqué avant validation.");
    }
    window.history.replaceState(null,"","/espace?tab=achats");
    setTab("achats");
   }

   // Also reconcile pending SasPay purchases whenever the buyer opens the
   // account. This covers lost return redirects and sessions restored later.
   const {data:{session:activeSession}}=await db.auth.getSession();
   if(activeSession?.access_token){
    const {data:pendingPurchases}=await db.from("purchases")
     .select("id")
     .eq("provider","saspay")
     .eq("status","pending")
     .limit(10);
    for(const pending of pendingPurchases||[]){
     if(!active)break;
     try{
      await fetch("/api/saspay/confirm",{
       method:"POST",
       headers:{"Content-Type":"application/json","Authorization":`Bearer ${activeSession.access_token}`},
       body:JSON.stringify({purchaseId:pending.id}),
       cache:"no-store"
      });
     }catch(e){
      console.error("SasPay pending purchase reconciliation failed:",e);
     }
    }
   }

   const [purchasesResult,productsResult]=await Promise.all([
    db.from("purchases").select("id,status,amount_xof,created_at,products(title,short_description)").order("created_at",{ascending:false}),
    db.from("products").select("id,title,slug,short_description,description,price_xof,thumbnail_path").eq("status","published").order("created_at",{ascending:false})
   ]);
   if(!active)return;
   if(purchasesResult.error)setError(purchasesResult.error.message);
   else setRows((purchasesResult.data||[]) as unknown as Purchase[]);
   if(productsResult.error)setError(productsResult.error.message);
   else {
 const items=(productsResult.data||[]) as Product[];
 const withImages=await Promise.all(items.map(async item=>{
  if(!item.thumbnail_path)return {...item,thumbnail_url:null};
  const {data}=await db.storage.from("product-assets").createSignedUrl(item.thumbnail_path,3600);
  return {...item,thumbnail_url:data?.signedUrl||null};
 }));
 if(active)setProducts(withImages);
}
   setLoading(false);
  })();
  return ()=>{active=false;};
 },[]);

 async function logout(){
  const {error}=await db.auth.signOut();
  if(error){setError(error.message);return;}
  window.location.replace("/");
 }
 async function download(purchaseId:string,fileNumber:1|2){
  setError("");
  try{
   const {data:{session},error:sessionError}=await db.auth.getSession();
   if(sessionError||!session?.access_token)throw new Error("Votre session a expiré. Reconnectez-vous.");
   const response=await fetch(`/api/purchases/download?purchaseId=${encodeURIComponent(purchaseId)}&file=${fileNumber}`,{
    headers:{Authorization:`Bearer ${session.access_token}`},
    cache:"no-store"
   });
   const result=await response.json().catch(()=>null);
   if(!response.ok||!result?.url)throw new Error(result?.error||"Téléchargement impossible.");
   window.location.assign(result.url);
  }catch(e){setError(e instanceof Error?e.message:"Téléchargement impossible.");}
 }
 function chooseTab(next:"catalogue"|"achats"){
  setTab(next);setNotice("");window.history.replaceState(null,"",next==="catalogue"?"/espace?tab=catalogue":"/espace?tab=achats");
 }
 async function startPurchase(productId:string){
  if(purchasing)return;
  setPurchasing(productId);setNotice("");setError("");
  try{
   const {data:{session},error:sessionError}=await db.auth.getSession();
   if(sessionError||!session?.access_token)throw new Error("Votre session a expiré. Reconnectez-vous.");
   const response=await fetch("/api/saspay/checkout",{
    method:"POST",
    headers:{"Content-Type":"application/json","Authorization":`Bearer ${session.access_token}`},
    body:JSON.stringify({productId})
   });
   const result=await response.json().catch(()=>null);
   if(!response.ok||!result?.checkoutUrl)throw new Error(result?.error||"Impossible de démarrer le paiement.");
   window.location.assign(result.checkoutUrl);
  }catch(e){
   setError(e instanceof Error?e.message:"Le paiement n'a pas pu être initialisé.");
   setPurchasing(null);
  }
 }

 return <main className="dashboard shell espace-page">
  <header className="topbar espace-topbar">
   <a className="wordmark" href="/espace" aria-label="Projevia — catalogue">PROJEVIA<span>.</span></a>
   <nav className="account-nav" aria-label="Navigation de l'espace personnel">
    <button className={tab==="catalogue"?"active":""} onClick={()=>chooseTab("catalogue")}><Store size={16}/> Catalogue</button>
    <button className={tab==="achats"?"active":""} onClick={()=>chooseTab("achats")}><ShoppingBag size={16}/> Mes achats</button>
   </nav>
   <div className="navright account-actions">
    <span className="account-identity"><UserRound size={15}/><span>{fullName||email||"Mon compte"}</span></span>
    {isAdmin&&<a className="button" href="/admin"><ShieldCheck size={15}/> Administration</a>}
    <button className="button logout-button" onClick={logout}><LogOut size={15}/> Déconnexion</button>
   </div>
  </header>

  <section className="dash-head espace-heading">
   <div className="eyebrow">{tab==="catalogue"?"DÉCOUVRIR PROJEVIA":"VOTRE ESPACE PERSONNEL"}</div>
   <h1>{tab==="catalogue"?"Le catalogue des concepts":"Mes achats"}</h1>
   <p>{tab==="catalogue"?"Explorez les concepts et leurs dossiers pour donner forme à vos idées.":"Retrouvez vos achats et téléchargez les dossiers dont le paiement a été confirmé."}</p>
  </section>

  {error&&<p className="message">{error}</p>}
  {notice&&<div className="notice-panel"><LockKeyhole size={18}/><p>{notice}</p></div>}

  {loading?<p className="loading-copy">Chargement de votre espace…</p>:tab==="catalogue"?
   products.length===0?
    <div className="empty"><PackageOpen size={28}/><h3>Le catalogue se prépare</h3><p>Les premiers concepts seront bientôt publiés. Vous pourrez les retrouver ici.</p><a className="button" href="/#catalogue">Voir la présentation publique</a></div>:
    <div className="member-product-grid">{products.map(product=><article className="member-product" key={product.id}>
     <div className="member-product-art">{product.thumbnail_url?<img src={product.thumbnail_url} alt={product.title}/>:<><BookOpen size={30}/><span>CONCEPT PROJEVIA</span></>}</div>
     <div className="member-product-body"><h2>{product.title}</h2><p>{(product.description||product.short_description).length>180&&!expanded.includes(product.id)?(product.description||product.short_description).slice(0,180).trim()+"…":(product.description||product.short_description)}</p>{(product.description||product.short_description).length>180&&<button className="read-more" onClick={()=>setExpanded(v=>v.includes(product.id)?v.filter(x=>x!==product.id):[...v,product.id])}>{expanded.includes(product.id)?"Voir moins":"Voir plus"}</button>}<div className="member-product-bottom"><strong>{money(product.price_xof)}</strong><button className="button primary" disabled={purchasing===product.id} onClick={()=>void startPurchase(product.id)}>{purchasing===product.id?"Préparation…":"Acheter"} <ArrowRight size={15}/></button></div></div>
    </article>)}</div>
   :
   rows.length===0?
    <div className="empty"><PackageOpen size={28}/><h3>Aucun achat pour le moment</h3><p>Les dossiers achetés apparaîtront ici après confirmation du paiement.</p><button className="button primary" onClick={()=>chooseTab("catalogue")}>Découvrir le catalogue <ArrowRight size={15}/></button></div>:
    <div className="purchase-list">{rows.map(row=><article className="purchase" key={row.id}><div className="purchase-icon"><BookOpen/></div><div className="purchase-copy"><h3>{row.products?.title||"Concept Projevia"}</h3><p>{row.products?.short_description}</p><small>{new Date(row.created_at).toLocaleDateString("fr-FR")} · {row.status==="paid"?"Paiement confirmé":row.status==="failed"?"Paiement échoué":row.status==="refunded"?"Remboursé":"En attente"}</small></div><div className="purchase-action">{row.status==="paid"?<div className="download-pair"><button className="button primary" onClick={()=>void download(row.id,1)}><Download size={15}/> Télécharger le PDF 1</button><button className="button primary" onClick={()=>void download(row.id,2)}><Download size={15}/> Télécharger le PDF 2</button></div>:<span className="status">Non disponible</span>}</div></article>)}</div>
  }
  <p className="secure-foot"><ShieldCheck size={15}/> Les documents sont accessibles uniquement après confirmation du paiement.</p>
 </main>;
}

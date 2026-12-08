import { resolveManagedSitePassword, type UnifiedRegProfile } from "./store";

/**
 * Generates a self-contained browser bookmarklet that fills the user's own username, email,
 * and site password into standard React / HTML registration or login inputs on any relay site.
 *
 * Strictly user-initiated: NEVER clicks submit and NEVER touches CAPTCHAs / verification gates.
 */
export function buildAutofillBookmarklet(profile: UnifiedRegProfile, specificDomain?: string): string {
  const email = profile.email.trim();
  const user = profile.username.trim() || (email.includes("@") ? email.split("@")[0]! : "");
  const pwd = specificDomain
    ? resolveManagedSitePassword(profile, specificDomain)
    : profile.masterPassword.trim();
  const perSite = !specificDomain && profile.perSiteDerived;

  const code = `(function(){
var E=${JSON.stringify(email)},U=${JSON.stringify(user)},M=${JSON.stringify(pwd)},D=${perSite ? "1" : "0"};
function dp(b,h){
  if(!D||!b)return b;
  var s=b+"::"+h.toLowerCase()+"::rp_site_v1",h1=0x811c9dc5,h2=0x9e3779b9;
  for(var i=0;i<s.length;i++){var c=s.charCodeAt(i);h1=Math.imul(h1^c,0x01000193)>>>0;h2=Math.imul(h2^((c+i*31)&255),0x85ebca6b)>>>0;}
  var up="ABCDEFGHJKLMNPQRSTUVWXYZ",lo="abcdefghijkmnopqrstuvwxyz",di="23456789",al=up+lo+di,o="",x=h1,y=h2;
  for(var j=0;j<10;j++){x=Math.imul(x^(x>>>15),0x2c1b3c6d)>>>0;y=Math.imul(y^(y>>>13),0x297a2d39)>>>0;o+=al[((x^y)>>>0)%al.length];}
  return "Rp"+up[(h1>>>0)%up.length]+lo[(h2>>>0)%lo.length]+di[((h1^h2)>>>0)%di.length]+o+"!";
}
var P=dp(M,location.hostname);
var setVal=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set;
function fill(el,val){if(!el||!val)return;el.focus();setVal.call(el,val);el.dispatchEvent(new Event("input",{bubbles:true}));el.dispatchEvent(new Event("change",{bubbles:true}));}
var ins=[].slice.call(document.querySelectorAll("input:not([type=hidden]):not([disabled])"));
var n=0;
ins.forEach(function(el){
  var t=(el.type||"").toLowerCase();
  var meta=((el.name||"")+" "+(el.id||"")+" "+(el.placeholder||"")+" "+(el.getAttribute("autocomplete")||"")).toLowerCase();
  if(t==="password"){fill(el,P);n++;}
  else if(t==="email"||/email|邮箱/.test(meta)){fill(el,E);n++;}
  else if((t==="text"||!t)&&/user|account|账号|用户|name/.test(meta)&&!/code|验证码|invite|邀请/.test(meta)){fill(el,U||E);n++;}
});
var tip=document.createElement("div");
tip.textContent="RelayPrice 已填入 "+n+" 项（请自行完成验证码并确认提交）";
tip.style.cssText="position:fixed;top:16px;right:16px;z-index:2147483647;background:#0f172a;color:#fff;padding:10px 14px;border-radius:10px;font:600 12px/1.4 system-ui,sans-serif;box-shadow:0 10px 25px rgba(0,0,0,.3);";
document.body.appendChild(tip);
setTimeout(function(){tip.remove();},3200);
})();`;

  return "javascript:" + encodeURIComponent(code.replace(/\n+/g, ""));
}

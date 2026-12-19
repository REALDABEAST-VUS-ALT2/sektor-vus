const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {randomBytes}=require('node:crypto');

const host = '0.0.0.0';
const port = Number(process.env.PORT || 3001);
const root = __dirname;
const dataFile = path.join(root, '.sektor-lan-data.json');
const mimeTypes = {
  '.css':'text/css; charset=utf-8',
  '.html':'text/html; charset=utf-8',
  '.js':'text/javascript; charset=utf-8',
  '.json':'application/json; charset=utf-8',
  '.svg':'image/svg+xml'
};
const clients = new Set();
let data = {};
let pendingSave = Promise.resolve();
const globalOwnerChallenges=new Map();

const officialNexusListings = [
  {id:'shop-neon-poster',name:'Neon Alley Poster',type:'art',price:120,owner:'Market',itemData:{name:'Neon Alley Poster',type:'art',description:'A vibrant cyberpunk print for your Nexus collection.'}},
  {id:'shop-signal-badge',name:'Signal Corps Badge',type:'collectible',price:240,owner:'Market',itemData:{name:'Signal Corps Badge',type:'collectible',description:'An official-issued badge from the Nexus signal corps.'}},
  {id:'shop-vortex-token',name:'Vortex Challenge Token',type:'collectible',price:350,owner:'Market',itemData:{name:'Vortex Challenge Token',type:'collectible',description:'A team token earned for surviving the Vortex frontline.'}},
  {id:'shop-field-jacket',name:'Frontline Field Jacket',type:'wearable',price:480,owner:'Market',itemData:{name:'Frontline Field Jacket',type:'wearable',description:'A lightweight jacket with Vortex field markings.'}},
  {id:'shop-night-visor',name:'Nightfall Visor',type:'wearable',price:620,owner:'Market',itemData:{name:'Nightfall Visor',type:'wearable',description:'A limited night-operation visor for your profile collection.'}},
  {id:'shop-dropzone-pack',name:'Dropzone Supply Pack',type:'supply',price:800,owner:'Market',itemData:{name:'Dropzone Supply Pack',type:'supply',description:'A premium supply bundle for frontline deployments.'}},
  {id:'shop-synth-loop',name:'Afterhours Synth Loop',type:'sound',price:950,owner:'Market',itemData:{name:'Afterhours Synth Loop',type:'sound',description:'An original atmospheric synth loop for Sektor hangouts.'}},
  {id:'shop-holo-emote',name:'Hologram Emote',type:'collectible',price:1250,owner:'Market',itemData:{name:'Hologram Emote',type:'collectible',description:'A rare holographic emote for Nexus social rooms.'}},
  {id:'shop-commander-plate',name:'Commander Nameplate',type:'profile',price:1800,owner:'Market',itemData:{name:'Commander Nameplate',type:'profile',description:'A gold-edged nameplate for high-level operators.'}},
  {id:'shop-experimental-core',name:'Experimental Core',type:'rare',price:2500,owner:'Market',itemData:{name:'Experimental Core',type:'rare',description:'A mysterious prototype core from the Nexus research division.'}}
];

try {
  data = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Expected a JSON object.');
} catch (error) {
  if (error.code !== 'ENOENT') {
    console.error('Could not read LAN server data:', error.message);
    process.exit(1);
  }
}

function segments(pathname) {
  return pathname.split('/').filter(Boolean);
}

function readAt(pathname) {
  let value = data;
  for (const segment of segments(pathname)) {
    if (value == null || typeof value !== 'object') return null;
    value = value[segment];
  }
  return value === undefined ? null : value;
}

function writeAt(pathname, value) {
  const keys = segments(pathname);
  if (keys.some(key => ['__proto__','constructor','prototype'].includes(key))) {
    throw new Error('Invalid data path.');
  }
  if (!keys.length) {
    if (value != null && (typeof value !== 'object' || Array.isArray(value))) throw new Error('Root data must be an object.');
    data = value == null ? {} : resolveServerValues(value);
    return;
  }
  let parent = data;
  for (const key of keys.slice(0, -1)) {
    if (!parent[key] || typeof parent[key] !== 'object' || Array.isArray(parent[key])) parent[key] = {};
    parent = parent[key];
  }
  if (value == null) delete parent[keys[keys.length - 1]];
  else parent[keys[keys.length - 1]] = resolveServerValues(value);
}

function resolveServerValues(value) {
  if (Array.isArray(value)) return value.map(resolveServerValues);
  if (!value || typeof value !== 'object') return value;
  if (value['.sv'] === 'timestamp') return Date.now();
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, resolveServerValues(child)]));
}

function persist() {
  const serialized = JSON.stringify(data);
  const save = pendingSave.catch(() => {})
    .then(() => fs.promises.writeFile(dataFile + '.tmp', serialized))
    .then(() => fs.promises.rename(dataFile + '.tmp', dataFile));
  pendingSave = save;
  return save.catch(error => {
    console.error('Could not save LAN server data:', error.message);
    error.statusCode = 500;
    throw error;
  });
}

function sendJson(response, status, value) {
  response.writeHead(status, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
  response.end(value === undefined ? '' : JSON.stringify(value));
}

function notify(pathname) {
  for (const client of clients) {
    if (client.path === pathname || client.path.startsWith(pathname + '/') || pathname.startsWith(client.path + '/')) {
      client.response.write('data: ' + JSON.stringify(readAt(client.path)) + '\n\n');
    }
  }
}

function collectBody(request) {
  return new Promise((resolve, reject) => {
    let body = '';
    request.setEncoding('utf8');
    request.on('data', chunk => {
      body += chunk;
      if (body.length > 16 * 1024 * 1024) {
        reject(new Error('Request body exceeds 16 MB.'));
        request.destroy();
      }
    });
    request.on('end', () => {
      try { resolve(JSON.parse(body || 'null')); }
      catch { reject(new Error('Request body must be valid JSON.')); }
    });
    request.on('error', reject);
  });
}

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost');
  if (url.pathname === '/') {
    const params = new URLSearchParams(url.searchParams);
    params.set('lan', '1');
    response.writeHead(302, {Location:'/VUS-Servers.html?' + params.toString(), 'Cache-Control':'no-store'});
    return response.end();
  }
  if (url.pathname === '/api/data') {
    const dataPath = url.searchParams.get('path') || '';
    try {
      if (request.method === 'GET') return sendJson(response, 200, readAt(dataPath));
      if (request.method === 'PUT') {
        writeAt(dataPath, await collectBody(request));
        await persist();
        notify(dataPath);
        return sendJson(response, 204);
      }
      if (request.method === 'PATCH') {
        const values = await collectBody(request);
        if (!values || typeof values !== 'object' || Array.isArray(values)) throw new Error('Update body must be an object.');
        for (const [key, value] of Object.entries(values)) writeAt([dataPath, key].filter(Boolean).join('/'), value);
        await persist();
        notify(dataPath);
        Object.keys(values).forEach(key => notify([dataPath, key].filter(Boolean).join('/')));
        return sendJson(response, 204);
      }
      if (request.method === 'DELETE') {
        writeAt(dataPath, null);
        await persist();
        notify(dataPath);
        return sendJson(response, 204);
      }
      response.setHeader('Allow', 'GET, PUT, PATCH, DELETE');
      return sendJson(response, 405, {error:'Method not allowed.'});
    } catch (error) {
      return sendJson(response, error.statusCode || 400, {error:error.message});
    }
  }

  if (url.pathname === '/api/security/global-owner/request') {
    if(request.method!=='POST'){
      response.setHeader('Allow','POST');
      return sendJson(response,405,{error:'Method not allowed.'});
    }
    try{
      const body=await collectBody(request);
      const userKey=String(body.userKey||'').trim();
      if(!userKey)return sendJson(response,401,{error:'Sign in before requesting owner confirmation.'});
      const webhook=process.env.DISCORD_OWNER_WEBHOOK;
      const resendKey=process.env.RESEND_API_KEY;
      const email=process.env.OWNER_NOTIFICATION_EMAIL;
      if(!webhook&&!resendKey)return sendJson(response,503,{error:'Discord or email owner notifications are not configured.'});
      const code=String(randomBytes(3).readUIntBE(0,3)%1000000).padStart(6,'0');
      globalOwnerChallenges.set(userKey,{code,expiresAt:Date.now()+30000});
      setTimeout(()=>{
        const challenge=globalOwnerChallenges.get(userKey);
        if(challenge&&challenge.expiresAt<=Date.now())globalOwnerChallenges.delete(userKey);
      },31000);
      const deliveries=[];
      if(webhook){
        const discordResponse=await fetch(webhook,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({content:'Sektor global-owner confirmation code: `'+code+'` — expires in 30 seconds.'})});
        if(!discordResponse.ok)return sendJson(response,502,{error:'Discord delivery failed.'});
        deliveries.push('Discord');
      }
      if(resendKey&&email){
        const emailResponse=await fetch('https://api.resend.com/emails',{method:'POST',headers:{Authorization:'Bearer '+resendKey,'Content-Type':'application/json'},body:JSON.stringify({from:'Sektor Security <onboarding@resend.dev>',to:[email],subject:'Sektor global-owner confirmation',html:'<p>Your one-time Sektor owner code is <strong>'+code+'</strong>.</p><p>It expires in 30 seconds.</p>'})});
        if(!emailResponse.ok)return sendJson(response,502,{error:'Email delivery failed.'});
        deliveries.push('email');
      }
      return sendJson(response,200,{expiresIn:30,deliveries});
    }catch(error){
      return sendJson(response,500,{error:error.message||'Could not send owner code.'});
    }
  }

  if (url.pathname === '/api/security/global-owner/verify') {
    if(request.method!=='POST'){
      response.setHeader('Allow','POST');
      return sendJson(response,405,{error:'Method not allowed.'});
    }
    try{
      const body=await collectBody(request);
      const userKey=String(body.userKey||'').trim();
      const code=String(body.code||'').trim();
      const challenge=globalOwnerChallenges.get(userKey);
      if(!challenge)return sendJson(response,400,{error:'Request a new owner code.'});
      if(Date.now()>challenge.expiresAt){globalOwnerChallenges.delete(userKey);return sendJson(response,410,{error:'The owner code expired.'});}
      if(code!==challenge.code)return sendJson(response,401,{error:'That owner code is incorrect.'});
      globalOwnerChallenges.delete(userKey);
      return sendJson(response,200,{verified:true});
    }catch(error){
      return sendJson(response,500,{error:error.message||'Could not verify owner code.'});
    }
  }

  if (url.pathname === '/api/sektor-owner/claim') {
    if(request.method!=='POST'){
      response.setHeader('Allow','POST');
      return sendJson(response,405,{error:'Method not allowed.'});
    }
    try{
      const body=await collectBody(request);
      const userKey=String(body.userKey||'').trim();
      if(!userKey)return sendJson(response,401,{error:'Sign in before claiming global owner.'});
      const owner=readAt('sektorOwner/ownerKey');
      if(owner&&String(owner)!==userKey)return sendJson(response,409,{error:'A global owner is already claimed.'});
      writeAt('sektorOwner/ownerKey',userKey);
      writeAt('sektorOwner/claimedAt',Date.now());
      await persist();
      return sendJson(response,200,{claimed:true});
    }catch(error){
      return sendJson(response,500,{error:error.message||'Could not claim global owner.'});
    }
  }

  if (url.pathname === '/api/gift-codes/create') {
    if(request.method!=='POST')return sendJson(response,405,{error:'Method not allowed.'});
    try{
      const body=await collectBody(request);
      const owner=readAt('sektorOwner/ownerKey');
      if(!owner||String(owner)!==String(body.userKey||''))return sendJson(response,403,{error:'Only the global owner can create gift codes.'});
      const amount=Math.floor(Number(body.amount||0));
      if(!Number.isInteger(amount)||amount<1||amount>1000000)return sendJson(response,400,{error:'Choose an amount from 1 to 1,000,000 credits.'});
      const alphabet='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
      let code='SKT-';
      for(let group=0;group<2;group++){
        for(let index=0;index<4;index++)code+=alphabet[randomBytes(1)[0]%alphabet.length];
        if(group===0)code+='-';
      }
      const existing=readAt('sektorGiftCodes/codes');
      const codes=Array.isArray(existing)?existing:[];
      codes.push({code,amount,redeemed:false,createdBy:String(body.userKey),createdAt:Date.now()});
      writeAt('sektorGiftCodes/codes',codes.slice(-500));
      await persist();
      return sendJson(response,200,{code,amount,codes:codes.slice(-50)});
    }catch(error){
      return sendJson(response,500,{error:error.message||'Could not create gift code.'});
    }
  }

  if (url.pathname === '/api/gift-codes/list') {
    if(request.method!=='GET')return sendJson(response,405,{error:'Method not allowed.'});
    const owner=readAt('sektorOwner/ownerKey');
    const userKey=url.searchParams.get('userKey')||'';
    if(!owner||String(owner)!==userKey)return sendJson(response,403,{error:'Only the global owner can view gift codes.'});
    const codes=readAt('sektorGiftCodes/codes');
    return sendJson(response,200,{codes:Array.isArray(codes)?codes.slice(-50):[]});
  }

  if (url.pathname === '/api/gift-codes/redeem') {
    if(request.method!=='POST')return sendJson(response,405,{error:'Method not allowed.'});
    try{
      const body=await collectBody(request);
      const userKey=String(body.userKey||'').trim();
      const code=String(body.code||'').trim().toUpperCase();
      if(!userKey||!/^SKT-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code))return sendJson(response,400,{error:'Sign in and enter a valid gift code.'});
      const codes=readAt('sektorGiftCodes/codes');
      const entries=Array.isArray(codes)?codes:[];
      const entry=entries.find(item=>item&&item.code===code);
      if(!entry||entry.redeemed)return sendJson(response,404,{error:'That gift code is invalid or already redeemed.'});
      entry.redeemed=true;
      entry.redeemedBy=userKey;
      entry.redeemedAt=Date.now();
      writeAt('sektorGiftCodes/codes',entries);
      const world=readAt('nexus/sharedWorld');
      let balance=Number(entry.amount||0);
      if(world&&Array.isArray(world.users)){
        const user=world.users.find(item=>String(item?.username||'').toLowerCase()===String(body.username||'').toLowerCase());
        if(!user)return sendJson(response,404,{error:'The Sektor account was not found.'});
        user.balance=Number(user.balance||0)+Number(entry.amount||0);
        balance=user.balance;
      }
      await persist();
      notify('nexus/sharedWorld');
      return sendJson(response,200,{amount:Number(entry.amount),balance});
    }catch(error){
      return sendJson(response,500,{error:error.message||'Could not redeem gift code.'});
    }
  }

  if (url.pathname === '/api/nexus/boost-purchase') {
    if (request.method !== 'POST') {
      response.setHeader('Allow', 'POST');
      return sendJson(response, 405, {error:'Method not allowed.'});
    }
    try {
      const purchase=await collectBody(request);
      const world=readAt('nexus/sharedWorld');
      if(!world||!Array.isArray(world.users)) return sendJson(response,404,{error:'The Nexus world is not available.'});
      const user=world.users.find(entry=>String(entry?.username||'').toLowerCase()===String(purchase.username||'').toLowerCase());
      if(!user) return sendJson(response,401,{error:'Sign in to buy Server Boost.'});
      if(Number(user.balance||0)<10000) return sendJson(response,400,{error:'You need 10,000 Sektorium.'});
      user.balance=Number(user.balance||0)-10000;
      await persist();
      notify('nexus/sharedWorld');
      return sendJson(response,200,{balance:user.balance});
    } catch(error) {
      return sendJson(response,error.statusCode||400,{error:error.message});
    }
  }

  if (url.pathname === '/api/payments/create-checkout-session') {
    if (request.method !== 'POST') {
      response.setHeader('Allow','POST');
      return sendJson(response,405,{error:'Method not allowed.'});
    }
    try{
      const secret=process.env.STRIPE_SECRET_KEY;
      if(!secret) return sendJson(response,503,{error:'Real-money checkout is not configured.'});
      const body=await collectBody(request);
      const packages={
        spark:{credits:1000,cents:99,name:'Sektor Spark Credit Pack'},
        pulse:{credits:5500,cents:499,name:'Sektor Pulse Credit Vault'},
        nova:{credits:12000,cents:999,name:'Sektor Nova Credit Drop'},
        legend:{credits:30000,cents:1999,name:'Sektor Legend Credit Vault'}
      };
      const pack=packages[body.packageId];
      if(!pack) return sendJson(response,400,{error:'Choose a valid credit package.'});
      if(!String(body.userKey||'').trim()) return sendJson(response,401,{error:'Sign in before purchasing credits.'});
      if(!/^https?:\/\//i.test(String(body.origin||''))) return sendJson(response,400,{error:'Invalid checkout origin.'});
      const origin=new URL(body.origin).origin;
      const form=new URLSearchParams({
        mode:'payment',
        success_url:origin+'/VUS-Servers.html?shop=paid&session_id={CHECKOUT_SESSION_ID}',
        cancel_url:origin+'/VUS-Servers.html?shop=canceled',
        'line_items[0][quantity]':'1',
        'line_items[0][price_data][currency]':'usd',
        'line_items[0][price_data][unit_amount]':String(pack.cents),
        'line_items[0][price_data][product_data][name]':pack.name,
        client_reference_id:String(body.userKey),
        'metadata[userKey]':String(body.userKey),
        'metadata[credits]':String(pack.credits),
        'metadata[packageId]':String(body.packageId)
      });
      const checkout=await fetch('https://api.stripe.com/v1/checkout/sessions',{
        method:'POST',
        headers:{Authorization:'Bearer '+secret,'Content-Type':'application/x-www-form-urlencoded'},
        body:form
      });
      const result=await checkout.json();
      if(!checkout.ok) return sendJson(response,502,{error:result.error?.message||'Payment checkout could not be created.'});
      return sendJson(response,200,{url:result.url});
    }catch(error){
      return sendJson(response,500,{error:error.message||'Could not create checkout.'});
    }
  }

  if (url.pathname === '/api/payments/verify-session') {
    if (request.method !== 'GET') {
      response.setHeader('Allow','GET');
      return sendJson(response,405,{error:'Method not allowed.'});
    }
    try{
      const secret=process.env.STRIPE_SECRET_KEY;
      if(!secret) return sendJson(response,503,{error:'Real-money checkout is not configured.'});
      const sessionId=url.searchParams.get('session_id');
      const userKey=url.searchParams.get('user_key');
      if(!sessionId||!userKey) return sendJson(response,400,{error:'Missing payment verification data.'});
      const checkout=await fetch('https://api.stripe.com/v1/checkout/sessions/'+encodeURIComponent(sessionId),{
        headers:{Authorization:'Bearer '+secret}
      });
      const session=await checkout.json();
      if(!checkout.ok) return sendJson(response,404,{error:session.error?.message||'Payment session was not found.'});
      if(session.payment_status!=='paid') return sendJson(response,402,{error:'Payment is not complete.'});
      if(String(session.client_reference_id||session.metadata?.userKey||'')!==String(userKey)) return sendJson(response,403,{error:'This payment belongs to another account.'});
      const credits=Number(session.metadata?.credits||0);
      if(!Number.isInteger(credits)||credits<1) return sendJson(response,400,{error:'Payment package is invalid.'});
      const used=readAt('sektorPayments/usedSessions');
      if(used&&typeof used==='object'&&used[sessionId]) return sendJson(response,200,{alreadyApplied:true,credits:0});
      writeAt('sektorPayments/usedSessions/'+sessionId,true);
      await persist();
      return sendJson(response,200,{alreadyApplied:false,credits});
    }catch(error){
      return sendJson(response,500,{error:error.message||'Could not verify payment.'});
    }
  }

  if (url.pathname === '/api/nexus/settle-auctions') {
    if (request.method !== 'POST') {
      response.setHeader('Allow', 'POST');
      return sendJson(response, 405, {error:'Method not allowed.'});
    }
    const world = readAt('nexus/sharedWorld');
    if (!world || !Array.isArray(world.auctions) || !Array.isArray(world.users)) {
      return sendJson(response, 200, world || {});
    }
    if (!Array.isArray(world.chat)) world.chat = [];
    const now = Date.now();
    let changed = false;
    for (const auction of world.auctions) {
      if (auction.status === 'sold' || auction.status === 'unsold' || !Number.isFinite(auction.endsAt) || auction.endsAt > now) continue;
      const seller = world.users.find(user => user.username === auction.seller);
      const bidder = world.users.find(user => user.username === auction.bidder);
      const item = auction.itemData && typeof auction.itemData === 'object' ? auction.itemData : {
        name:auction.item, type:'item', description:'Won in a Nexus auction.'
      };
      if (seller && bidder && bidder.username !== seller.username && Number(auction.bid) > 0) {
        seller.balance = Number(seller.balance || 0) + Number(auction.bid);
        if (!Array.isArray(bidder.inventory)) bidder.inventory = [];
        bidder.inventory.push({...item,id:'inventory-' + now + '-' + Math.random().toString(16).slice(2),quantity:1});
        auction.status = 'sold';
        world.chat.push({user:'Auction',text:auction.item + ' sold to ' + bidder.username + ' for ' + auction.bid + ' Sektorium.'});
      } else {
        if (seller) {
          if (!Array.isArray(seller.inventory)) seller.inventory = [];
          seller.inventory.push({...item,id:'inventory-' + now + '-' + Math.random().toString(16).slice(2),quantity:1});
        }
        if (bidder && Number(auction.bid) > 0) bidder.balance = Number(bidder.balance || 0) + Number(auction.bid);
        auction.status = 'unsold';
        world.chat.push({user:'Auction',text:auction.item + ' ended without a winning bid; the item was returned.'});
      }
      auction.settledAt = now;
      changed = true;
    }
    if (changed) {
      world.chat = world.chat.slice(-100);
      try {
        await persist();
      } catch (error) {
        return sendJson(response, error.statusCode || 500, {error:error.message});
      }
      notify('nexus/sharedWorld');
    }
    return sendJson(response, 200, world);
  }

  if (url.pathname === '/api/nexus/buy') {
    if (request.method !== 'POST') {
      response.setHeader('Allow', 'POST');
      return sendJson(response, 405, {error:'Method not allowed.'});
    }
    try {
      const purchase = await collectBody(request);
      const world = readAt('nexus/sharedWorld');
      if (!world || !Array.isArray(world.listings) || !Array.isArray(world.users)) {
        return sendJson(response, 404, {error:'The Nexus world is not available.'});
      }
      if (!Array.isArray(world.listings)) world.listings = [];
      const officialListing=officialNexusListings.find(entry=>entry.id===purchase.listingId);
      if (officialListing && !world.listings.some(entry=>entry.id===officialListing.id)) world.listings.push({...officialListing,itemData:{...officialListing.itemData}});
      const listing = world.listings.find(entry => entry.id === purchase.listingId);
      const buyer = world.users.find(entry => entry.username === purchase.buyer);
      if (!listing) return sendJson(response, 404, {error:'That listing is no longer available.'});
      if (!buyer) return sendJson(response, 401, {error:'Sign in to buy this item.'});
      if (listing.owner === buyer.username) return sendJson(response, 400, {error:'You cannot buy your own listing.'});
      const price = Number(listing.price);
      if (!Number.isInteger(price) || price < 1) return sendJson(response, 400, {error:'This listing has an invalid price.'});
      if (Number(buyer.balance || 0) < price) return sendJson(response, 400, {error:'You do not have enough Sektorium.'});
      const previousWorld = JSON.parse(JSON.stringify(world));
      buyer.balance = Number(buyer.balance || 0) - price;
      const seller = world.users.find(entry => entry.username === listing.owner);
      if (seller) seller.balance = Number(seller.balance || 0) + price;
      if (!Array.isArray(buyer.inventory)) buyer.inventory = [];
      const itemData = listing.itemData && typeof listing.itemData === 'object' ? listing.itemData : {
        name:listing.name, type:listing.type || 'item', description:'Purchased from the Nexus marketplace.', media:''
      };
      buyer.inventory.push({
        id:'inventory-' + Date.now() + '-' + Math.random().toString(16).slice(2),
        name:itemData.name || listing.name,
        quantity:1,
        type:itemData.type || listing.type || 'item',
        description:itemData.description || 'Purchased from the Nexus marketplace.',
        media:itemData.media || ''
      });
      if (listing.owner !== 'Market') world.listings = world.listings.filter(entry => entry.id !== listing.id);
      if (!Array.isArray(world.chat)) world.chat = [];
      world.chat.push({user:'Market',text:buyer.username + ' bought ' + listing.name + '.'});
      world.chat = world.chat.slice(-100);
      try {
        await persist();
      } catch (error) {
        writeAt('nexus/sharedWorld', previousWorld);
        throw error;
      }
      notify('nexus/sharedWorld');
      return sendJson(response, 200, world);
    } catch (error) {
      return sendJson(response, error.statusCode || 400, {error:error.message});
    }
  }

  if (url.pathname === '/api/events' && request.method === 'GET') {
    const client = {path:url.searchParams.get('path') || '', response};
    response.writeHead(200, {'Content-Type':'text/event-stream','Cache-Control':'no-cache','Connection':'keep-alive'});
    response.write('data: ' + JSON.stringify(readAt(client.path)) + '\n\n');
    clients.add(client);
    request.on('close', () => clients.delete(client));
    return;
  }

  const requestedPath = decodeURIComponent(url.pathname === '/' ? '/VUS-Servers.html' : url.pathname);
  const filePath = path.resolve(root, '.' + requestedPath);
  if (!filePath.startsWith(root + path.sep) || path.basename(filePath).startsWith('.')) {
    response.writeHead(404);
    return response.end('Not found');
  }
  fs.readFile(filePath, (error, contents) => {
    if (error) {
      response.writeHead(404);
      return response.end('Not found');
    }
    response.writeHead(200, {'Content-Type':mimeTypes[path.extname(filePath)] || 'application/octet-stream','Cache-Control':'no-cache'});
    response.end(contents);
  });
});

server.listen(port, host, () => {
  console.log('Sektor LAN server is ready. Open one of these addresses on this network:');
  const interfaces = os.networkInterfaces();
  for (const addresses of Object.values(interfaces)) {
    for (const address of addresses || []) {
      if (address.family === 'IPv4' && !address.internal) console.log('  http://' + address.address + ':' + port + '/?lan=1');
    }
  }
  console.log('Share the same address with others on your Wi-Fi. Server data is stored in .sektor-lan-data.json.');
  console.log('Stop the server with Ctrl+C.');
});

process.on('SIGINT', () => server.close(() => process.exit(0)));

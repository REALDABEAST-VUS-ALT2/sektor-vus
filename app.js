function friendConversationId(friendKey) { return [state.user.key, friendKey].sort().join('_'); }
function friendAvatarMarkup(friend) { return friend.avatar ? '<span class="friend-nav-avatar"><img src="' + esc(friend.avatar) + '" alt=""></span>' : '<span class="friend-nav-avatar">' + esc((friend.username || '?').slice(0,2).toUpperCase()) + '</span>'; }
let friendsLoadPromise=null;
let friendRequestsRefreshTimer=0;
const presenceAwayDelay=5*60*1000;
const typingPresenceDelay=5*1000;
let presenceAwayTimer=0;
let typingPresenceTimer=0;
let currentTypingPresenceContext='';
let currentPresenceStatus='online';
async function applyEquippedChatName(element,userKey) {
  if(!element||!userKey)return;
  const nameClasses=[
    'cosmetic-name-rainbow','cosmetic-name-glow','cosmetic-name-neon',
    'cosmetic-name-chrome','cosmetic-name-gold','cosmetic-name-gradient','cosmetic-name-ice'
  ];
  element.classList.remove(...nameClasses);
  try{
    let equipped=state.user?.key===userKey?state.user.equippedCosmetics:null;
    if(!equipped){
      const snapshot=await db.ref('users/'+safe(userKey)+'/equippedCosmetics').get();
      equipped=snapshot.val()&&typeof snapshot.val()==='object'?snapshot.val():null;
    }
    if(equipped?.name&&nameClasses.includes('cosmetic-name-'+equipped.name))element.classList.add('cosmetic-name-'+equipped.name);
  }catch(error){}
}
let lastPresenceActivityAt=Date.now();
function normalizeOnlinePresence(value) {
  const users={};
  Object.entries(value||{}).forEach(([key,record])=>{
    if(!record||typeof record!=='object')return;
    const sessions=[];
    if(record.key)sessions.push(record);
    Object.values(record).forEach(session=>{
      if(session&&typeof session==='object'&&session.key)sessions.push(session);
    });
    if(!sessions.length)return;
    const newestFirst=(first,second)=>Number(second.lastActive||second.joinedAt||0)-Number(first.lastActive||first.joinedAt||0);
    const activeSessions=sessions.filter(session=>session.status!=='away').sort(newestFirst);
    const typingSession=sessions.filter(session=>session.typing&&session.typingContext).sort((first,second)=>Number(second.typingAt||0)-Number(first.typingAt||0))[0];
    users[key]={...((activeSessions[0]||sessions.sort(newestFirst)[0])),key,status:activeSessions.length?'online':'away',
      typing:!!typingSession,typingContext:typingSession?.typingContext||''};
  });
  return users;
}
function publishPresenceFields(fields) {
  if(!state.onlinePresenceRef)return;
  state.onlinePresenceRef.update(fields).catch(error=>{
    console.warn('[Sektor] Online presence unavailable; continuing in local mode.',error);
    state.onlinePresenceRef=null;
  });
}
function setPresenceStatus(status) {
  if(!state.onlinePresenceRef||currentPresenceStatus===status)return;
  currentPresenceStatus=status;
  publishPresenceFields({status,lastActive:firebase.database.ServerValue.TIMESTAMP});
}
function clearTypingPresence() {
  clearTimeout(typingPresenceTimer);
  typingPresenceTimer=0;
  if(!currentTypingPresenceContext)return;
  currentTypingPresenceContext='';
  publishPresenceFields({typing:false,typingContext:'',typingAt:null});
}
function typingContextForCurrentView() {
  if(state.dmFriend)return 'dm:'+friendConversationId(state.dmFriend.key);
  if(state.activeView==='server'&&state.server&&state.channel)return 'server:'+state.server.code+':'+state.channel;
  return '';
}
function clearTypingPresenceIfContextChanged() {
  if(currentTypingPresenceContext&&currentTypingPresenceContext!==typingContextForCurrentView())clearTypingPresence();
}
function setTypingPresence(context) {
  if(currentTypingPresenceContext===context)return;
  currentTypingPresenceContext=context;
  publishPresenceFields({typing:true,typingContext:context,typingAt:firebase.database.ServerValue.TIMESTAMP});
}
function schedulePresenceAway() {
  clearTimeout(presenceAwayTimer);
  if(!state.onlinePresenceRef)return;
  const remaining=Math.max(0,presenceAwayDelay-(Date.now()-lastPresenceActivityAt));
  presenceAwayTimer=window.setTimeout(()=>{
    setPresenceStatus('away');
    clearTypingPresence();
  },remaining);
}
function notePresenceActivity() {
  if(!state.onlinePresenceRef||document.visibilityState==='hidden')return;
  lastPresenceActivityAt=Date.now();
  setPresenceStatus('online');
  schedulePresenceAway();
}
function handleMessageTyping() {
  if(!state.onlinePresenceRef||document.visibilityState==='hidden')return;
  notePresenceActivity();
  const context=typingContextForCurrentView();
  if(!context||!els.messageInput.value.trim()) {
    clearTypingPresence();
    return;
  }
  setTypingPresence(context);
  clearTimeout(typingPresenceTimer);
  typingPresenceTimer=window.setTimeout(clearTypingPresence,typingPresenceDelay);
}
function presenceStatusFor(userKey,typingContext='') {
  const presence=state.onlineUsers?.[userKey];
  if(!presence)return state.activeView==='server'&&state.serverPresence?.[userKey]?'online':'offline';
  if(presence.typing&&(!typingContext||presence.typingContext===typingContext))return 'typing';
  return presence.status==='away'?'away':'online';
}
function presenceStatusLabel(status) {
  return status==='typing'?'Typing…':status==='away'?'Away':status==='online'?'Online':'Offline';
}
function startPresenceActivityTracking() {
  if(state.presenceActivityTracking)return;
  state.presenceActivityTracking=true;
  ['pointerdown','keydown','touchstart','wheel'].forEach(eventName=>document.addEventListener(eventName,notePresenceActivity,{passive:true}));
  document.addEventListener('visibilitychange',()=>{
    if(document.visibilityState==='hidden') {
      clearTimeout(presenceAwayTimer);
      setPresenceStatus('away');
      clearTypingPresence();
    } else notePresenceActivity();
  });
}
function updateDmPresenceStatus() {
  updateChannelTypingIndicator();
  if(!els.dmPresenceStatus)return;
  if(!state.dmFriend) {
    els.dmPresenceStatus.hidden=true;
    return;
  }
  const status=presenceStatusFor(state.dmFriend.key,'dm:'+friendConversationId(state.dmFriend.key));
  els.dmPresenceStatus.className='dm-presence-status is-'+status;
  els.dmPresenceStatus.textContent=presenceStatusLabel(status);
  els.dmPresenceStatus.title=state.onlineUsers?.[state.dmFriend.key]?'Sektor is open in at least one session.':'Sektor is not open in any active session.';
  els.dmPresenceStatus.hidden=false;
}
function updateChannelTypingIndicator() {
  if(!els.typingIndicator)return;
  const context=state.activeView==='server'?typingContextForCurrentView():'';
  const typers=Object.values(state.onlineUsers||{}).filter(person=>person&&person.key!==state.user?.key&&person.typing&&person.typingContext===context);
  if(!context||!typers.length) {
    els.typingIndicator.hidden=true;
    return;
  }
  const names=typers.slice(0,2).map(person=>String(person.name||'Someone'));
  const label=typers.length===1?names[0]+' is typing…':typers.length===2?names.join(' and ')+' are typing…':names.join(', ')+' and '+(typers.length-2)+' others are typing…';
  els.typingIndicator.textContent=label;
  els.typingIndicator.title=label;
  const typingNameClasses=['cosmetic-name-rainbow','cosmetic-name-glow','cosmetic-name-neon','cosmetic-name-chrome','cosmetic-name-gold','cosmetic-name-gradient','cosmetic-name-ice'];
  els.typingIndicator.classList.remove(...typingNameClasses);
  const typingName=typers[0]?.equippedCosmetics?.name;
  if(typingName&&typingNameClasses.includes('cosmetic-name-'+typingName))els.typingIndicator.classList.add('cosmetic-name-'+typingName);
  const typingEffectClasses=['typing-effect-sparkles','typing-effect-pulse','typing-effect-glitch','typing-effect-hearts','typing-effect-lightning','typing-effect-bubbles','typing-effect-comet','typing-effect-snow'];
  els.typingIndicator.classList.remove(...typingEffectClasses);
  const typingEffect=typers[0]?.equippedCosmetics?.effect;
  if(typingEffect&&typingEffectClasses.includes('typing-effect-'+typingEffect))els.typingIndicator.classList.add('typing-effect-'+typingEffect);
  els.typingIndicator.hidden=false;
}
function startOnlinePresence() {
  if (!state.user || state.onlinePresenceRef) return;
  state.onlinePresenceRef = db.ref('onlineUsers/' + state.user.key + '/' + voiceSessionId);
  state.onlinePresenceListRef = db.ref('onlineUsers');
  currentPresenceStatus=document.visibilityState==='hidden'?'away':'online';
  const establishPresence=()=>state.onlinePresenceRef.onDisconnect().remove().then(()=>state.onlinePresenceRef.set({
    key:state.user.key,name:state.user.username,avatar:state.user.avatar||'',status:currentPresenceStatus,typing:false,typingContext:'',equippedCosmetics:profileCustomizationDefaults(state.user).equippedCosmetics,
    joinedAt:firebase.database.ServerValue.TIMESTAMP,lastActive:firebase.database.ServerValue.TIMESTAMP
  })).then(()=>{
    startPresenceActivityTracking();
    if(document.visibilityState==='hidden') {
      setPresenceStatus('away');
      clearTypingPresence();
    } else schedulePresenceAway();
  }).catch(error=>{
    console.warn('[Sektor] Online presence unavailable; continuing in local mode.',error);
    state.onlinePresenceRef=null;
  });
  if(firebase===globalThis.firebase) {
    state.onlinePresenceConnectionRef=db.ref('.info/connected');
    state.onlinePresenceConnectionHandler=snap=>{
      if(snap.val()!==true) {
        state.onlinePresenceConnected=false;
        clearTimeout(presenceAwayTimer);
        return;
      }
      const reconnect=state.onlinePresenceConnectedOnce;
      state.onlinePresenceConnected=true;
      state.onlinePresenceConnectedOnce=true;
      if(reconnect) {
        currentPresenceStatus=document.visibilityState==='hidden'||Date.now()-lastPresenceActivityAt>=presenceAwayDelay?'away':'online';
        clearTimeout(typingPresenceTimer);
        typingPresenceTimer=0;
        currentTypingPresenceContext='';
      }
      establishPresence();
    };
    state.onlinePresenceConnectionRef.on('value',state.onlinePresenceConnectionHandler);
  } else establishPresence();
  state.onlinePresenceHandler = snap => {
    state.onlineUsers = normalizeOnlinePresence(snap.val());
    if (els.friendsBtn.classList.contains('active')) renderFriendsArea();
    if(state.activeView==='server'&&state.server)renderMembers(state.serverPresence);
    updateDmPresenceStatus();
  };
  state.onlinePresenceListRef.on('value', state.onlinePresenceHandler);
}
async function loadFriends({silent=false}={}) {
  if (!state.user) return;
  if (friendsLoadPromise) return friendsLoadPromise;
  const refreshButton=$('refreshFriendRequestsBtn');
  const requestStatus=$('friendRequestsStatus');
  if (refreshButton) refreshButton.disabled=true;
  if (requestStatus) requestStatus.textContent='Refreshing…';
  friendsLoadPromise=(async()=>{
    try {
      const friendsSnap = await db.ref('users/' + state.user.key + '/friends').get();
      const friendKeys = Object.keys(friendsSnap.val() || {});
      const friendUsers = await Promise.all(friendKeys.map(async key => { const snap = await db.ref('users/' + key).get(); return snap.exists() ? {key, ...snap.val()} : null; }));
      state.friends = friendUsers.filter(friend => friend && friend.key !== state.user.key);
      const requestsSnap = await db.ref('users/' + state.user.key + '/friendRequestsIncoming').get();
      state.friendRequests = Object.entries(requestsSnap.val() || {}).map(([key, request]) => ({key, ...request})).filter(request => (request.fromKey || request.key) !== state.user.key);
      if (requestStatus) requestStatus.textContent=state.friendRequests.length?'Updated just now':'';
    } catch (error) {
      if (requestStatus) requestStatus.textContent='Could not refresh · try again';
      if (!silent) showError('Could not load friends and direct messages. '+(error.message||'Check your connection and try again.'));
    } finally {
      friendsLoadPromise=null;
      if (refreshButton) refreshButton.disabled=false;
      renderFriendsArea();
      renderFriendRequests();
      renderFriendsDirectory();
    }
  })();
  return friendsLoadPromise;
}
function startFriendRequestRefresh() {
  if (friendRequestsRefreshTimer) clearInterval(friendRequestsRefreshTimer);
  friendRequestsRefreshTimer=window.setInterval(()=>{
    if (state.user&&document.visibilityState!=='hidden') loadFriends({silent:true});
  },30_000);
}
function renderFriendsArea() {
  if (!els.friendsList) return;
  els.friendsList.innerHTML = '';
  if (!state.friends.length) return;
  state.friends.forEach(friend => {
    const row = document.createElement('button'); row.type = 'button'; row.className = 'friend-nav-row' + (state.dmFriend && state.dmFriend.key === friend.key ? ' active' : '');
    const status=presenceStatusFor(friend.key);
    row.innerHTML = friendAvatarMarkup(friend) + '<span class="friend-nav-name">' + esc(friend.username) + '</span><span class="friend-nav-status is-'+status+'" title="'+presenceStatusLabel(status)+'">'+presenceStatusLabel(status)+'</span>';
    row.onclick = () => openPrivateDm(friend);
    els.friendsList.appendChild(row);
  });
}
function renderFriendRequests() {
  if (!els.friendRequestsList) return;
  els.friendRequestsList.innerHTML = '';
  if (!state.friendRequests.length) { els.friendRequestsList.innerHTML = '<div class="friends-empty">No pending requests.</div>'; return; }
  state.friendRequests.forEach(request => {
    const row = document.createElement('div'); row.className = 'friend-request-row';
    row.innerHTML = '<span>' + esc(request.fromUsername || 'Friend request') + '</span><button type="button">Accept</button>';
    row.querySelector('button').onclick = () => acceptFriendRequest(request);
    els.friendRequestsList.appendChild(row);
  });
}
function renderFriendsDirectory() {
  if (!els.friendsDirectory) return;
  els.friendsDirectory.innerHTML = '<div class="friend-directory-title">Your friends</div>';
  if (!state.friends.length) return;
  state.friends.forEach(friend => {
    const row = document.createElement('button'); row.type = 'button'; row.className = 'friend-directory-row';
    const status=presenceStatusFor(friend.key);
    row.innerHTML = friendAvatarMarkup(friend) + '<span>' + esc(friend.username) + '</span><small class="friend-directory-status is-'+status+'">'+presenceStatusLabel(status)+'</small>';
    row.onclick = () => openPrivateDm(friend); els.friendsDirectory.appendChild(row);
  });
}
async function acceptFriendRequest(request) {
  const friendKey = request.fromKey || request.key;
  if (!friendKey || friendKey === state.user.key) return;
  try {
    const updates = {};
    updates['users/' + state.user.key + '/friends/' + friendKey] = {since:firebase.database.ServerValue.TIMESTAMP};
    updates['users/' + friendKey + '/friends/' + state.user.key] = {since:firebase.database.ServerValue.TIMESTAMP};
    updates['users/' + state.user.key + '/friendRequestsIncoming/' + friendKey] = null;
    updates['users/' + friendKey + '/friendRequestsOutgoing/' + state.user.key] = null;
    await db.ref().update(updates);
    await loadFriends();
  } catch (error) { showError('Could not accept that friend request.'); }
}
async function openFriendsArea() {
  closeMessageSearch();
  resetPendingMessages();
  const navigationVersion=state.navigationVersion=(state.navigationVersion||0)+1;
  state.activeView='friends';
  stopNotificationRefresh();
  document.getElementById('notificationPanel').hidden=true;
  if (state.server) state.lastServerCode=state.server.code;
  await clearSubscriptions();
  closePrivateDm();
  if (navigationVersion!==state.navigationVersion) return;
  state.server=null;state.channel='';state.editMode=false;
  applyProfileTheme();
  renderServerPoll();
  els.appView.classList.add('friends-view','friends-home-view');els.appView.classList.remove('private-dm-view','no-server');
  els.friendsBtn.classList.add('active');els.friendsList.hidden=false;
  els.friendsBackBtn.hidden=true;
  els.friendRequestsPanel.hidden=false;els.friendsDirectory.hidden=false;
  els.textChannelsLabel.hidden=true;els.textChannels.hidden=true;
  els.voiceChannelsLabel.hidden=true;els.voiceChannels.hidden=true;
  els.voiceMembers.hidden=true;els.voiceControls.hidden=true;
  els.ownerTools.hidden=true;els.gamesPanel.hidden=true;els.friendHome.hidden=false;
  els.friendHome.innerHTML='<div class="friend-home-header"><div><div class="friend-home-title">Friends &amp; DMs</div><div class="friend-home-subtitle">Private conversations are separate from servers.</div></div><button class="friend-home-add" type="button">＋ Add friend</button></div><div class="friend-home-empty">Choose a friend from the rail to start a private conversation.</div>';
  els.friendHome.querySelector('.friend-home-add').onclick=openFriendModal;
  els.announcement.hidden=true;els.ownerComposer.hidden=true;updateDmPresenceStatus();
  setMessageDraftStatus('');
  els.messages.hidden=true;els.messageForm.hidden=true;
  els.serverName.textContent='Friends & DMs';els.serverCode.textContent='';els.copyServerInvite.hidden=true;els.copyInviteStatus.textContent='';
  els.serverSettings.hidden=true;els.editModeBtn.hidden=true;
  if(els.serverBoostPanel)els.serverBoostPanel.hidden=true;
  els.channelHash.textContent='◎';els.channelName.textContent='Friends';
  els.channelTopic.textContent='Private conversations';els.channelPermission.textContent='';
  els.textChannels.replaceChildren();els.voiceChannels.replaceChildren();
  renderServerRail();
  loadFriends();
}
async function openPrivateDm(friend) {
  closeMessageSearch();
  resetPendingMessages();
  const navigationVersion=state.navigationVersion=(state.navigationVersion||0)+1;
  state.activeView = 'friends';
  stopNotificationRefresh();
  document.getElementById('notificationPanel').hidden=true;
  if (state.server) state.lastServerCode=state.server.code;
  await clearSubscriptions();
  closePrivateDm();
  if (navigationVersion!==state.navigationVersion) return;
  state.server=null;state.channel='';state.editMode=false;
  applyProfileTheme();
  renderServerPoll();
  els.appView.classList.add('friends-view','private-dm-view'); els.appView.classList.remove('friends-home-view','no-server');
  els.friendsBtn.classList.add('active'); els.friendsList.hidden = false;
  els.friendsBackBtn.hidden=false;
  els.friendRequestsPanel.hidden = false; els.friendsDirectory.hidden = false;
  els.textChannelsLabel.hidden = true; els.textChannels.hidden = true;
  els.voiceChannelsLabel.hidden = true; els.voiceChannels.hidden = true;
  els.voiceMembers.hidden = true; els.voiceControls.hidden = true;
  els.ownerTools.hidden = true; els.gamesPanel.hidden = true; els.friendHome.hidden = true;
  state.dmFriend=friend;state.channel='';updateDmPresenceStatus();
  els.serverName.textContent='Direct Messages';els.serverCode.textContent='';els.copyServerInvite.hidden=true;els.copyInviteStatus.textContent='';
  els.serverSettings.hidden=true;els.editModeBtn.hidden=true;
  if(els.serverBoostPanel)els.serverBoostPanel.hidden=true;
  replyTo=null;
  els.channelHash.textContent='@';els.channelName.textContent=friend.username;
  els.channelTopic.textContent='Private messages';els.channelPermission.textContent='DM';
  els.announcement.hidden=true;els.ownerComposer.hidden=true;els.friendHome.hidden=true;
  clearTimeout(state.moderationTimer);state.moderationTimer=0;
  els.messageForm.querySelectorAll('input,button').forEach(control=>{control.disabled=false;});
  els.messages.hidden=false;els.messageForm.hidden=false;els.messageForm.removeAttribute('hidden');
  els.messages.innerHTML='<div class="empty-state">Loading private messages…</div>';
  els.messageInput.placeholder='Message @'+friend.username;
  els.textChannels.replaceChildren();els.voiceChannels.replaceChildren();
  renderServerRail();renderFriendsArea();selectPrivateMessages();
}
function selectPrivateMessages() {
  closeMessageSearch();
  resetPendingMessages();
  clearTypingPresenceIfContextChanged();
  els.messages.innerHTML='<div class="empty-state">No messages yet. Say hello.</div>';
  if (!state.dmFriend) return;
  restoreCurrentMessageDraft();
  const friendKey=state.dmFriend.key;
  const ref=db.ref('dms/'+friendConversationId(friendKey)+'/messages').limitToLast(100);
  state.dmRef=ref;
  const renderPrivateMessage=(value,id)=>{
    if (!value||state.activeView!=='friends'||state.dmFriend?.key!==friendKey) return;
    renderMessage({...value,id,key:value.key||value.fromAccountKey||value.senderKey,
      name:value.name||value.fromUsername||'Friend'});
  };
  state.dmHandler=snap=>{
    renderPrivateMessage(snap.val(),snap.key);
  };
  ref.on('child_added',state.dmHandler,error=>{
    if (state.activeView==='friends'&&state.dmFriend?.key===friendKey)
      els.channelTopic.textContent='Private messages disconnected: '+(error.message||'check your connection');
  });
  ref.get().then(snapshot=>{
    if (state.activeView!=='friends'||state.dmFriend?.key!==friendKey) return;
    Object.entries(snapshot.val()||{}).forEach(([id,value])=>renderPrivateMessage(value,id));
  }).catch(error=>{
    if (state.activeView==='friends'&&state.dmFriend?.key===friendKey)
      els.channelTopic.textContent='Could not load private messages: '+(error.message||'check your connection');
  });
}
async function sendPrivateMessage(text) {
  if (!state.dmFriend || !state.user || (!text&&!pendingImage&&!pendingAudio&&!pendingFile)) return;
  const friend=state.dmFriend;
  const draftContext=activeMessageDraftContext||messageDraftScope();
  const submittedDraft=els.messageInput.value;
  persistCurrentMessageDraft();
  const payload={fromAccountKey:state.user.key,name:state.user.username,avatar:state.user.avatar||'',
    key:state.user.key,text,image:pendingImage||'',audioData:pendingAudio||'',audioName:pendingAudioName||'',
    fileData:pendingFile?.data||'',fileName:pendingFile?.name||'',fileType:pendingFile?.type||'',
    messageStyle:currentMessageStyle(),replyTo,
    ts:firebase.database.ServerValue.TIMESTAMP};
  try {
    const messageRef=db.ref('dms/'+friendConversationId(friend.key)+'/messages').push();
    payload.id=messageRef.key;
    payload.ts=Date.now();
    renderMessage(payload);
    await messageRef.set(payload);
    clearMessageDraft(draftContext,submittedDraft);
    if (state.dmFriend?.key===friend.key&&activeMessageDraftContext===draftContext&&els.messageInput.value===submittedDraft) {
      els.messageInput.value='';autosizeMessageInput();pendingImage='';pendingAudio='';pendingAudioName='';pendingFile=null;replyTo=null;
      els.messageInput.placeholder='Message @'+friend.username;
      els.imageInput.value='';els.imageButton.textContent='＋';els.audioInput.value='';els.audioButton.textContent='♪';
      fileInput.value='';fileButton.textContent='▤';
      els.mentionSuggestions.hidden=true;
    }
  } catch(error) {
    const failed=[...els.messages.querySelectorAll('.message')].find(item=>item.dataset.messageId===payload.id);
    failed?.remove();
    delete messageCache[payload.id];
    els.channelTopic.textContent='Message failed: '+(error.message||'check your connection and retry');
  }
}
function makeLocalStorageDatabase() {
  const STORE_KEY = 'sektorLocalDatabase';
  const listeners = new Map();

  function readStore() {
    try {
      return JSON.parse(localStorage.getItem(STORE_KEY) || '{}');
    } catch (error) {
      return {};
    }
  }

  function writeStore(store) {
    localStorage.setItem(STORE_KEY, JSON.stringify(store));
  }

  function normalizedPath(path) {
    return String(path || '').split('/').filter(Boolean).join('/');
  }

  function getValueAt(path) {
    const cleanPath = normalizedPath(path);
    if (!cleanPath) return readStore();
    const store = readStore();
    return cleanPath.split('/').reduce((value, segment) => value && typeof value === 'object' ? value[segment] : undefined, store);
  }

  function setValueAt(path, value) {
    const store = readStore();
    const segments = normalizedPath(path).split('/').filter(Boolean);
    let current = store;
    for (let index = 0; index < segments.length - 1; index += 1) {
      const segment = segments[index];
      if (!current[segment] || typeof current[segment] !== 'object') current[segment] = {};
      current = current[segment];
    }
    if (segments.length) current[segments[segments.length - 1]] = value;
    else Object.assign(store, value || {});
    writeStore(store);
  }

  function updateValueAt(path, patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      setValueAt(path, patch);
      return;
    }
    Object.entries(patch).forEach(([childPath, value]) => {
      setValueAt([path, childPath].filter(Boolean).join('/'), value);
    });
  }

  function deleteValueAt(path) {
    const store = readStore();
    const segments = normalizedPath(path).split('/').filter(Boolean);
    if (!segments.length) {
      writeStore({});
      return;
    }
    let current = store;
    for (let index = 0; index < segments.length - 1; index += 1) {
      const segment = segments[index];
      if (!current[segment] || typeof current[segment] !== 'object') return;
      current = current[segment];
    }
    delete current[segments[segments.length - 1]];
    writeStore(store);
  }

  function makeSnapshot(path, value) {
    const cleanPath = normalizedPath(path);
    return {
      key: cleanPath.split('/').filter(Boolean).pop() || null,
      val: () => value == null ? null : value,
      exists: () => value != null
    };
  }

  function captureListenerValues(path) {
    const changedPath = normalizedPath(path);
    const previousValues = new Map();
    listeners.forEach((callbacks, key) => {
      const separator = key.lastIndexOf(':');
      const listenerPath = key.slice(0, separator);
      const eventName = key.slice(separator + 1);
      if ((eventName === 'value' && (!listenerPath || changedPath === listenerPath || changedPath.startsWith(listenerPath + '/'))) ||
          (eventName === 'child_added' && (changedPath === listenerPath || changedPath.startsWith(listenerPath + '/')))) {
        previousValues.set(key, getValueAt(listenerPath));
      }
    });
    return previousValues;
  }

  function notifyChanges(path, previousValues) {
    const changedPath = normalizedPath(path);
    listeners.forEach((callbacks, key) => {
      const separator = key.lastIndexOf(':');
      const listenerPath = key.slice(0, separator);
      const eventName = key.slice(separator + 1);
      if (!previousValues.has(key)) return;
      const currentValue = getValueAt(listenerPath);
      if (eventName === 'value') {
        callbacks.forEach(callback => callback(makeSnapshot(listenerPath, currentValue)));
        return;
      }
      const oldValue = previousValues.get(key);
      if (changedPath === listenerPath) {
        Object.entries(currentValue || {}).forEach(([childKey, childValue]) => {
          if (!oldValue || !Object.prototype.hasOwnProperty.call(oldValue, childKey)) {
            const childSnapshot = makeSnapshot([listenerPath, childKey].filter(Boolean).join('/'), childValue);
            childSnapshot.key = childKey;
            callbacks.forEach(callback => callback(childSnapshot));
          }
        });
        return;
      }
      const childKey = changedPath.slice(listenerPath ? listenerPath.length + 1 : 0).split('/')[0];
      if (childKey && (!oldValue || !Object.prototype.hasOwnProperty.call(oldValue, childKey)) &&
          currentValue && Object.prototype.hasOwnProperty.call(currentValue, childKey)) {
        const childSnapshot = makeSnapshot([listenerPath, childKey].filter(Boolean).join('/'), currentValue[childKey]);
        childSnapshot.key = childKey;
        callbacks.forEach(callback => callback(childSnapshot));
      }
    });
  }

  function createReference(path = '') {
    const cleanPath = normalizedPath(path);
    return {
      path: cleanPath,
      key: cleanPath.split('/').filter(Boolean).pop() || null,
      child(nextPath) {
        return createReference([cleanPath, normalizedPath(nextPath)].filter(Boolean).join('/'));
      },
      limitToLast() { return this; },
      async get() {
        return makeSnapshot(cleanPath, getValueAt(cleanPath));
      },
      async set(value) {
        const previousValues = captureListenerValues(cleanPath);
        setValueAt(cleanPath, value);
        notifyChanges(cleanPath, previousValues);
        return value;
      },
      async update(values) {
        const previousValues = captureListenerValues(cleanPath);
        updateValueAt(cleanPath, values);
        notifyChanges(cleanPath, previousValues);
        return values;
      },
      async remove() {
        const previousValues = captureListenerValues(cleanPath);
        deleteValueAt(cleanPath);
        notifyChanges(cleanPath, previousValues);
        return null;
      },
      push(value) {
        const key = (globalThis.crypto && crypto.randomUUID ? crypto.randomUUID() : 'local-' + Date.now() + '-' + Math.random().toString(16).slice(2));
        const childRef = this.child(key);
        if (value !== undefined) {
          childRef.set(value);
        }
        return childRef;
      },
      on(eventName, callback) {
        const eventKey = cleanPath + ':' + eventName;
        const handlers = listeners.get(eventKey) || [];
        handlers.push(callback);
        listeners.set(eventKey, handlers);
        const value = getValueAt(cleanPath);
        if (eventName === 'child_added') {
          Object.entries(value || {}).forEach(([childKey, childValue]) => {
            const childSnapshot = makeSnapshot([cleanPath, childKey].filter(Boolean).join('/'), childValue);
            childSnapshot.key = childKey;
            callback(childSnapshot);
          });
        } else {
          callback(makeSnapshot(cleanPath, value));
        }
        return callback;
      },
      off(eventName, callback) {
        const eventKey = cleanPath + ':' + eventName;
        if (!callback) {
          listeners.delete(eventKey);
          return;
        }
        const handlers = listeners.get(eventKey) || [];
        const nextHandlers = handlers.filter(handler => handler !== callback);
        if (nextHandlers.length) listeners.set(eventKey, nextHandlers); else listeners.delete(eventKey);
      },
      onDisconnect() {
        return { remove: async () => {}, cancel: async () => {} };
      }
    };
  }

  return { ref: createReference };
}

function makeLocalAuth() {
  return {
    currentUser: null,
    async signInAnonymously() {
      this.currentUser = { uid: 'local-user' };
      return { user: this.currentUser };
    }
  };
}

const useLanBackend = new URLSearchParams(location.search).get('lan') === '1';
const localFirebase = {
  initializeApp: () => ({
    database: () => makeLocalStorageDatabase(),
    auth: () => makeLocalAuth()
  }),
  database: { ServerValue: { TIMESTAMP: { '.sv': 'timestamp' } } },
  auth: () => makeLocalAuth()
};
const firebase = globalThis.firebase || localFirebase;

const firebaseApp = firebase.apps && firebase.apps.length ? firebase.app() : firebase.initializeApp();
const db = firebaseApp.database();
const firebaseAuth = firebase.auth ? firebase.auth() : makeLocalAuth();
const state = { user:null, servers:[], server:null, channel:"general", activeView:'server', editMode:false, gameRef:null, gameHandler:null, dmFriend:null, dmRef:null, dmHandler:null, metaRef:null, metaHandler:null, presenceListRef:null, presenceHandler:null, unsubMessages:null, presenceRef:null, voiceRef:null, voiceSignalUnsub:null, voiceMembersUnsub:null, voiceChannel:null, localStream:null, mediaMode:'audio', peers:{}, serverMembers:{}, friends:[], friendRequests:[], nexusData:null, nexusLoaded:false, nexusLoading:false, nexusInitialized:false, nexusRef:null, nexusHandler:null, nexusError:'', globalOwnerKey:'' };
state.serverPresence = {};
const unreadChannelWatchers = new Map();
let lastNukeEventId = '';
let nukeAnimationTimer = 0;
let glassThemeTimer = 0;
let channelReadAt = {};
let unreadChannels = {};
let pendingMessageCount = 0;
let messageSearchResults = [];
let messageSearchIndex = -1;
let savedMessagesCache=null;
let messageDraftsCache=null;
let activeMessageDraftContext='';
let messageDraftSaveTimer=0;
const voiceSessionId = (globalThis.crypto && crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now()).replace(/[^a-zA-Z0-9_-]/g, '_');
const $ = id => document.getElementById(id);
const els = { authView:$('authView'), appView:$('appView'), loginTab:$('loginTab'), signupTab:$('signupTab'), username:$('usernameInput'), password:$('passwordInput'), authError:$('authError'), authStatus:$('authStatus'), authSubmit:$('authSubmit'), serverList:$('serverList'), serverName:$('serverName'), serverCode:$('serverCode'), serverHeaderIcon:$('serverHeaderIcon'), copyServerInvite:$('copyServerInvite'), copyInviteStatus:$('copyInviteStatus'), serverBoostPanel:$('serverBoostPanel'), friendsBtn:$('friendsBtn'), exploreBtn:$('exploreBtn'), friendsList:$('friendsList'), friendRequestsPanel:$('friendRequestsPanel'), friendRequestsList:$('friendRequestsList'), friendsDirectory:$('friendsDirectory'), textChannelsLabel:$('textChannelsLabel'), textChannels:$('textChannels'), voiceChannelsLabel:$('voiceChannelsLabel'), voiceChannels:$('voiceChannels'), voiceMembers:$('voiceMembers'), voiceControls:$('voiceControls'), muteVoice:$('muteVoiceBtn'), leaveVoice:$('leaveVoiceBtn'), videoStage:$('videoStage'), gamesPanel:$('gamesPanel'), mediaControlPopup:$('mediaControlPopup'), popupMuteBtn:$('popupMuteBtn'), popupCameraBtn:$('popupCameraBtn'), popupScreenBtn:$('popupScreenBtn'), popupLeaveBtn:$('popupLeaveBtn'), remoteAudio:$('remoteAudio'), ownerTools:$('ownerTools'), editModeBtn:$('editModeBtn'), channelName:$('channelName'), channelTopic:$('channelTopic'), dmPresenceStatus:$('dmPresenceStatus'), typingIndicator:$('typingIndicator'), savedMessagesToggle:$('savedMessagesToggle'), savedMessagesCount:$('savedMessagesCount'), messageDraftStatus:$('messageDraftStatus'), channelPermission:$('channelPermission'), connectionStatus:$('connectionStatus'), announcement:$('announcement'), announcementText:$('announcementText'), ownerComposer:$('ownerComposer'), announcementInput:$('announcementInput'), messages:$('messages'), messageForm:$('messageForm'), messageInput:$('messageInput'), mentionSuggestions:$('mentionSuggestions'), imageInput:$('imageInput'), imageButton:$('imageButton'), memberCount:$('memberCount'), membersList:$('membersList'), addFriend:$('addFriendBtn'), logout:$('logoutBtn'), newServer:$('newServerBtn'), joinServer:$('joinServerBtn'), serverSettings:$('serverSettingsBtn'), addChannel:$('addChannelBtn'), rank:$('rankBtn'), publish:$('publishAnnouncement'), modal:$('modal'), modalTitle:$('modalTitle'), modalBody:$('modalBody'), modalClose:$('modalClose'), youtubeOpenBtn:$('youtubeOpenBtn'), youtubePopup:$('youtubePopup'), youtubePopupClose:$('youtubePopupClose') };
document.addEventListener('pointermove',event=>{
  const view=els.authView&&!els.authView.hidden?els.authView:els.appView;
  if(!view)return;
  const rect=view.getBoundingClientRect();
  view.style.setProperty('--pointer-x',((event.clientX-rect.left)/Math.max(1,rect.width)*100).toFixed(2)+'%');
  view.style.setProperty('--pointer-y',((event.clientY-rect.top)/Math.max(1,rect.height)*100).toFixed(2)+'%');
},{passive:true});
els.audioInput = $('audioInput');
els.rankChoicePanel = $('rankChoicePanel');
els.unreadChannelCount = $('unreadChannelCount');
els.markAllReadBtn = $('markAllReadBtn');
els.channelHash = $('channelHash');
els.friendsBackBtn = $('friendsBackBtn');
els.jumpToLatest = $('jumpToLatest');
els.popupStopShareBtn=$('popupStopShareBtn');
els.serverPoll=$('serverPoll');
els.nukeOverlay=$('nukeOverlay');
els.createPollButton=$('createPollButton');
els.chatSearchToggle=$('chatSearchToggle');
els.chatSearchPanel=$('chatSearchPanel');
els.chatSearchInput=$('chatSearchInput');
els.chatSearchCount=$('chatSearchCount');
els.chatSearchPrevious=$('chatSearchPrevious');
els.chatSearchNext=$('chatSearchNext');
els.chatSearchClose=$('chatSearchClose');
const hasFirebaseBackend=firebase===globalThis.firebase;
let firebaseConnectionKnown=false;
let firebaseConnected=false;
function updateConnectionStatus() {
  if(!hasFirebaseBackend){
    els.connectionStatus.textContent='Local mode';
    els.connectionStatus.dataset.state='local';
    els.connectionStatus.title='Data is stored in this browser and is not shared online.';
  }else if(!navigator.onLine){
    els.connectionStatus.textContent='Offline';
    els.connectionStatus.dataset.state='offline';
    els.connectionStatus.title='Your device is offline. Reconnection will happen automatically.';
  }else if(!firebaseConnectionKnown||!firebaseConnected){
    els.connectionStatus.textContent=firebaseConnectionKnown?'Reconnecting…':'Connecting…';
    els.connectionStatus.dataset.state='connecting';
    els.connectionStatus.title='Waiting for the server connection.';
  }else{
    els.connectionStatus.textContent='Connected';
    els.connectionStatus.dataset.state='connected';
    els.connectionStatus.title='Connected to Sektor.';
  }
}
window.addEventListener('online',()=>{
  firebaseConnected=false;
  updateConnectionStatus();
});
window.addEventListener('offline',()=>{
  firebaseConnected=false;
  updateConnectionStatus();
});
if(hasFirebaseBackend){
  db.ref('.info/connected').on('value',snapshot=>{
    firebaseConnectionKnown=true;
    firebaseConnected=snapshot.val()===true;
    updateConnectionStatus();
  },error=>{
    firebaseConnectionKnown=true;
    firebaseConnected=false;
    updateConnectionStatus();
    console.error('[Sektor] Could not monitor the server connection.',error);
  });
}else updateConnectionStatus();
const fileInput = document.createElement('input');
const maxMessageAttachmentBytes = 10 * 1024 * 1024;
fileInput.type = 'file';
fileInput.hidden = true;
fileInput.setAttribute('aria-label', 'Choose a file to attach');
els.messageForm.appendChild(fileInput);
const fileButton = document.createElement('button');
fileButton.type = 'button';
fileButton.title = 'Attach a file (up to 10 MB)';
fileButton.setAttribute('aria-label', fileButton.title);
fileButton.textContent = '▤';
els.messageForm.insertBefore(fileButton, els.messageForm.querySelector('button[type="submit"]'));
els.friendHome = $('friendHome');
els.appView = $('appView');
els.audioButton = $('audioButton');
const sektorMusicInput = $('sektorMusicInput');
const sektorMusicFolderInput = $('sektorMusicFolderInput');
const sektorMusicAudio = $('sektorMusicAudio');
const sektorMusicName = $('sektorMusicName');
const sektorMusicStatus = $('sektorMusicStatus');
const sektorMusicTracksElement = $('sektorMusicTracks');
const sektorMusicCount = $('sektorMusicCount');
const sektorMusicLibrary = $('sektorMusicLibrary');
const sektorMusicLibraryToggle = $('sektorMusicLibraryToggle');
const sektorMusicClear = $('sektorMusicClear');
const sektorMusicSeek = $('sektorMusicSeek');
const sektorMusicElapsed = $('sektorMusicElapsed');
const sektorMusicDuration = $('sektorMusicDuration');
const sektorMusicPlay = $('sektorMusicPlay');
const sektorMusicPrevious = $('sektorMusicPrevious');
const sektorMusicNext = $('sektorMusicNext');
const sektorMusicRepeat = $('sektorMusicRepeat');
const sektorMusicVolume = $('sektorMusicVolume');
const sektorMusicSpeed = $('sektorMusicSpeed');
let sektorMusicTracks = [];
let sektorMusicIndex = -1;
let sektorMusicRepeatMode = 'all';
let signupMode = false;
const safe = value => String(value || '').replace(/[.#$\[\]/]/g, '_');
const esc = value => String(value || '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#039;'}[char]));
const keyFor = name => safe(name.trim().toLowerCase());
function isServerOwner() {
  const authUid=String(firebaseAuth.currentUser?.uid||'');
  return !!(state.server&&state.user&&(String(state.server.ownerKey||'').trim()===String(state.user.key||'').trim()||
    !!authUid&&String(state.server.ownerKey||'').trim()===authUid));
}
async function syncGlobalOwner() {
  if(!state.user?.key)return false;
  try{
    const snapshot=await db.ref('sektorOwner/ownerKey').get();
    const ownerKey=String(snapshot.val()||'');
    const authUid=String(firebaseAuth.currentUser?.uid||state.user.key);
    state.user.sektorOwner=ownerKey&&ownerKey===authUid;
    state.globalOwnerKey=ownerKey;
    persistShopSession();
    return state.user.sektorOwner;
  }catch(error){
    state.user.sektorOwner=false;
    state.globalOwnerKey='';
    return false;
  }
}
function isGlobalOwner() {
  const authUid=String(firebaseAuth.currentUser?.uid||state.user?.key||'');
  return !!(state.user?.sektorOwner&&state.globalOwnerKey&&String(state.globalOwnerKey)===authUid);
}
async function claimGlobalOwner() {
  if(!state.user?.key) throw new Error('Sign in before claiming global owner.');
  if(await syncGlobalOwner()) return 'already';
  const authUid=String(firebaseAuth.currentUser?.uid||'');
  if(!authUid) throw new Error('A secure Firebase session is required.');
  let claimed=false;
  const result=await db.ref('sektorOwner/ownerKey').transaction(current=>{
    if(current) return;
    claimed=true;
    return authUid;
  });
  if(!result.committed||!claimed) throw new Error('This Sektor account already has a global owner.');
  state.globalOwnerKey=authUid;
  state.user.sektorOwner=true;
  persistShopSession();
  try{
    await fetch('/api/sektor-owner/claim',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({userKey:state.user.key})});
  }catch(error){}
  return 'claimed';
}
async function requestGlobalOwnerChallenge() {
  const response=await fetch('/api/security/global-owner/request',{
    method:'POST',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify({userKey:state.user.key})
  });
  const result=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(result.error||'Could not send the owner code.');
  return result;
}
async function verifyGlobalOwnerChallenge(code) {
  const response=await fetch('/api/security/global-owner/verify',{
    method:'POST',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify({userKey:state.user.key,code:String(code||'').trim()})
  });
  const result=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(result.error||'Could not verify the owner code.');
  return result;
}
function openGlobalOwnerChallenge() {
  if(!state.user)return;
  document.querySelector('.global-owner-challenge')?.remove();
  const modalCard=els.modal.querySelector('.modal-card');
  if(!modalCard)return;
  const overlay=document.createElement('div');
  overlay.className='global-owner-challenge';
  overlay.innerHTML='<section role="dialog" aria-modal="true" aria-labelledby="globalOwnerTitle"><div class="global-owner-icon">◆</div><div><span>GLOBAL OWNER ACCESS</span><h3 id="globalOwnerTitle">Enter owner passcode</h3><p>The secret phrase was accepted. Enter the one-time owner passcode to unlock the gold theme, every Shop item, and gift-code creation.</p></div><div class="global-owner-code-row"><label for="globalOwnerPasscode">Owner passcode</label><input id="globalOwnerPasscode" class="modal-input" type="password" inputmode="numeric" maxlength="18" autocomplete="off" placeholder="18-digit passcode"></div><button id="confirmGlobalOwner" class="primary-btn" type="button">Unlock owner</button><button id="closeGlobalOwnerChallenge" class="global-owner-close" type="button" aria-label="Close">×</button><div id="globalOwnerError" class="error" role="status"></div></section>';
  modalCard.appendChild(overlay);
  const error=$('globalOwnerError');
  const passcode=$('globalOwnerPasscode');
  passcode.focus();
  overlay.querySelector('#closeGlobalOwnerChallenge').onclick=()=>overlay.remove();
  $('confirmGlobalOwner').onclick=async()=>{
    const confirm=$('confirmGlobalOwner');
    if(String(passcode.value||'').trim()!=='878738215652162013'){
      error.textContent='That passcode is not correct.';
      passcode.select();
      return;
    }
    confirm.disabled=true;
    try{
      const result=await claimGlobalOwner();
      const allCosmetics=sektorCosmetics.map(item=>item.id);
      state.user.cosmetics=allCosmetics;
      state.user.membershipTier='nova';
      state.user.shopCredits=999999;
      state.user.sektorCredits=999999;
      state.user.theme='gold';
      localStorage.setItem(profileThemeStorageKey(),'gold');
      saveLocalShopState({shopCredits:999999,sektorCredits:999999,cosmetics:allCosmetics,membershipTier:'nova'});
      persistShopSession();
      applyProfileTheme('gold');
      error.textContent=result==='claimed'?'Global owner unlocked.':'This account is already the global owner.';
      overlay.querySelector('section').classList.add('is-success');
      setTimeout(()=>overlay.remove(),1200);
      renderGlobalOwnerUi();
      setTimeout(()=>openSektorShop(),1300);
    }catch(verifyError){
      error.textContent=verifyError.message||'Could not verify the owner code.';
      confirm.disabled=false;
    }
  };
}
function renderGlobalOwnerUi() {
  if(!isGlobalOwner())return;
  document.querySelectorAll('[data-global-owner-status]').forEach(element=>element.remove());
  const badge=document.createElement('div');
  badge.className='global-owner-status';
  badge.dataset.globalOwnerStatus='true';
  badge.textContent='GLOBAL OWNER';
  els.modal.querySelector('.modal-card')?.appendChild(badge);
}
function hasServerPermission(permission) {
  if (!state.server || !state.user) return false;
  if (isServerOwner()||isGlobalOwner()) return true;
  const permissions=state.server.ranks?.[state.user.key]?.permissions||{};
  if (permissions[permission]===true) return true;
  if (permissions.manage===true && permission==='manageChannels') return true;
  return permissions.announce===true && permission==='manageAnnouncements';
}
function openOwnerGatedModal(permission, openModal, ...args) {
  if (!hasServerPermission(permission)) return;
  const server=state.server;
  const ownerKey=server.ownerKey;
  server.ownerKey=state.user.key;
  try { return openModal(...args); }
  finally { server.ownerKey=ownerKey; }
}
function isOwnerEditing() { return hasServerPermission('manageChannels') && state.editMode; }
function updateEditModeUi() {
  const canManageChannels=hasServerPermission('manageChannels');
  const canManageAnnouncements=hasServerPermission('manageAnnouncements');
  const enabled=canManageChannels&&state.editMode;
  if (els.editModeBtn) {
    els.editModeBtn.hidden = !canManageChannels;
    els.editModeBtn.setAttribute('aria-pressed', String(enabled));
    els.editModeBtn.textContent = enabled ? '✓' : '✎';
    els.editModeBtn.title = enabled ? 'Turn off channel edit mode' : 'Turn on channel edit mode';
    els.editModeBtn.setAttribute('aria-label', els.editModeBtn.title);
    els.editModeBtn.classList.toggle('active', enabled);
  }
  if (els.ownerTools) els.ownerTools.hidden = !canManageChannels;
  if (els.serverSettings) els.serverSettings.disabled = false;
  if (els.addChannel) els.addChannel.disabled = !canManageChannels;
  if (els.rank) {
    els.rank.hidden = !isServerOwner()&&!isGlobalOwner();
    els.rank.disabled = false;
  }
  if (els.announcementInput) els.announcementInput.disabled = !canManageAnnouncements;
  if (els.publish) els.publish.disabled = !canManageAnnouncements;
}
let pendingImage = '';
let announcementTagImageData = '';
let pendingAudio = '';
let pendingAudioName = '';
let pendingFile = null;
let replyTo = null;
const REACTION_EMOJIS = ['👍','❤️','😂','😮','😢','🎉','🔥','👏','✅','💯'];
function membershipLevel() {
  return sektorTiers.find(tier=>tier.id===state.user?.membershipTier)?.level||0;
}
function availableCustomEmojis() {
  const emojis=[];
  const add=emoji=>{
    const value=String(emoji||'').trim();
    if(value&&value.length<=200000&&!emojis.includes(value))emojis.push(value);
  };
  if(state.server?.boost?.enabled&&state.server.ranks?.[state.user?.key]){
    add(state.server.ranks[state.user.key].boostEmoji||state.server.boost.emoji);
  }
  if(membershipLevel()>=2){
    Object.values(state.user?.serverEmojis||{}).forEach(add);
  }
  return emojis;
}
function openEmojiPicker(anchor=document.activeElement) {
  document.querySelectorAll('.emoji-picker').forEach(picker=>picker!==anchor?.nextElementSibling&&picker.remove());
  const picker=document.getElementById('emojiPicker');
  if(!picker)return;
  if(!picker.hidden){picker.hidden=true;picker.replaceChildren();return;}
  picker.replaceChildren();
  const section=(title,items,custom=false)=>{
    if(!items.length)return;
    const heading=document.createElement('strong');
    heading.textContent=title;
    heading.className='emoji-picker-heading';
    const grid=document.createElement('div');
    grid.className='emoji-picker-grid';
    items.forEach(emoji=>{
      const button=document.createElement('button');
      button.type='button';
      button.className=custom?'custom-emoji-option':'';
      if(custom&&/^data:image\//i.test(emoji)){
        const image=document.createElement('img');
        image.src=emoji;
        image.alt='';
        button.replaceChildren(image);
      }else button.textContent=emoji;
      button.title=emoji;
      button.onclick=()=>{
        const input=els.messageInput;
        if(!input)return;
        const start=Number.isInteger(input.selectionStart)?input.selectionStart:input.value.length;
        const end=Number.isInteger(input.selectionEnd)?input.selectionEnd:input.value.length;
        input.setRangeText(emoji,start,end,'end');
        input.dispatchEvent(new Event('input',{bubbles:true}));
        input.focus();
      };
      grid.append(button);
    });
    picker.append(heading,grid);
  };
  section('Standard',REACTION_EMOJIS);
  section('Server & membership',availableCustomEmojis(),true);
  picker.hidden=false;
}
const messageCache = {};
const pingedMessages = new Set();
let pingAudioContext = null;
function playMentionPing() {
  try {
    const AudioContextClass = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AudioContextClass) return;
    pingAudioContext = pingAudioContext || new AudioContextClass();
    if (pingAudioContext.state === 'suspended') pingAudioContext.resume().catch(() => {});
    const oscillator = pingAudioContext.createOscillator();
    const volume = pingAudioContext.createGain();
    oscillator.type = 'sine';
    oscillator.frequency.setValueAtTime(880, pingAudioContext.currentTime);
    oscillator.frequency.setValueAtTime(1175, pingAudioContext.currentTime + .08);
    volume.gain.setValueAtTime(.0001, pingAudioContext.currentTime);
    volume.gain.exponentialRampToValueAtTime(.12, pingAudioContext.currentTime + .015);
    volume.gain.exponentialRampToValueAtTime(.0001, pingAudioContext.currentTime + .22);
    oscillator.connect(volume);
    volume.connect(pingAudioContext.destination);
    oscillator.start();
    oscillator.stop(pingAudioContext.currentTime + .23);
  } catch (error) {}
}
function playNukeSound() {
  try {
    const AudioContextClass = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AudioContextClass) return;
    pingAudioContext = pingAudioContext || new AudioContextClass();
    const context = pingAudioContext;
    if (context.state === 'suspended') context.resume().catch(() => {});
    const start = context.currentTime + 2.25;
    const roarBuffer = context.createBuffer(1, Math.floor(context.sampleRate * 2.4), context.sampleRate);
    const roarSamples = roarBuffer.getChannelData(0);
    for (let index = 0; index < roarSamples.length; index++) {
      roarSamples[index] = (Math.random() * 2 - 1) * Math.exp(-index / (context.sampleRate * .72));
    }
    const roar = context.createBufferSource();
    const roarFilter = context.createBiquadFilter();
    const roarGain = context.createGain();
    roar.buffer = roarBuffer;
    roarFilter.type = 'lowpass';
    roarFilter.frequency.setValueAtTime(5200, start);
    roarFilter.frequency.exponentialRampToValueAtTime(120, start + 2.25);
    roarGain.gain.setValueAtTime(.0001, start);
    roarGain.gain.exponentialRampToValueAtTime(.62, start + .025);
    roarGain.gain.exponentialRampToValueAtTime(.0001, start + 2.35);
    roar.connect(roarFilter);
    roarFilter.connect(roarGain);
    roarGain.connect(context.destination);
    roar.start(start);
    roar.stop(start + 2.4);
    const crackleBuffer = context.createBuffer(1, Math.floor(context.sampleRate * .55), context.sampleRate);
    const crackleSamples = crackleBuffer.getChannelData(0);
    for (let index = 0; index < crackleSamples.length; index++) {
      crackleSamples[index] = (Math.random() * 2 - 1) * Math.exp(-index / (context.sampleRate * .055));
    }
    const crackle = context.createBufferSource();
    const crackleFilter = context.createBiquadFilter();
    const crackleGain = context.createGain();
    crackle.buffer = crackleBuffer;
    crackleFilter.type = 'bandpass';
    crackleFilter.frequency.setValueAtTime(1250, start);
    crackleFilter.Q.setValueAtTime(.65, start);
    crackleGain.gain.setValueAtTime(.0001, start);
    crackleGain.gain.exponentialRampToValueAtTime(.72, start + .008);
    crackleGain.gain.exponentialRampToValueAtTime(.0001, start + .5);
    crackle.connect(crackleFilter);
    crackleFilter.connect(crackleGain);
    crackleGain.connect(context.destination);
    crackle.start(start);
    crackle.stop(start + .55);
    const rumble = context.createOscillator();
    const rumbleGain = context.createGain();
    rumble.type = 'triangle';
    rumble.frequency.setValueAtTime(58, start);
    rumble.frequency.exponentialRampToValueAtTime(24, start + 2.15);
    rumbleGain.gain.setValueAtTime(.0001, start);
    rumbleGain.gain.exponentialRampToValueAtTime(.48, start + .018);
    rumbleGain.gain.exponentialRampToValueAtTime(.0001, start + 2.25);
    rumble.connect(rumbleGain);
    rumbleGain.connect(context.destination);
    rumble.start(start);
    rumble.stop(start + 2.3);
    const ringStart = start + 3;
    [2360, 2394].forEach((frequency, index) => {
      const ring = context.createOscillator();
      const ringGain = context.createGain();
      ring.type = 'sine';
      ring.frequency.setValueAtTime(frequency, ringStart);
      ring.frequency.exponentialRampToValueAtTime(frequency - 260, ringStart + 3.1);
      ringGain.gain.setValueAtTime(.0001, ringStart);
      ringGain.gain.exponentialRampToValueAtTime(index ? .11 : .2, ringStart + .05);
      ringGain.gain.setValueAtTime(index ? .11 : .2, ringStart + 1.9);
      ringGain.gain.exponentialRampToValueAtTime(.0001, ringStart + 3.15);
      ring.connect(ringGain);
      ringGain.connect(context.destination);
      ring.start(ringStart);
      ring.stop(ringStart + 3.2);
    });
  } catch (error) {}
}
const unlockMentionAudio = () => {
  if (pingAudioContext?.state === 'suspended') pingAudioContext.resume().catch(() => {});
};
document.addEventListener('pointerdown', unlockMentionAudio);
document.addEventListener('keydown', unlockMentionAudio);
function closeYoutubePopup() { els.youtubePopup.hidden = true; }
const audiomackSource = document.createElement('section');
audiomackSource.className = 'sektor-audiomack-source';
audiomackSource.setAttribute('aria-label', 'Search on Audiomack');
audiomackSource.innerHTML = '<form class="sektor-audiomack-search" action="https://audiomack.com/search" method="get" target="_blank" rel="noopener noreferrer"><label for="audiomackSearch">Search Audiomack</label><div class="sektor-audiomack-search-row"><input id="audiomackSearch" name="q" type="search" maxlength="120" autocomplete="off" placeholder="Song or artist" required><button type="submit">Search</button></div></form><p>Search opens in a new tab so Sektor stays open. Paste a track link below to play it here.</p><form class="sektor-audiomack-embed-form"><label for="audiomackTrackUrl">Play a track in Sektor</label><div class="sektor-audiomack-search-row"><input id="audiomackTrackUrl" type="url" inputmode="url" autocomplete="off" placeholder="Paste an Audiomack track link" required><button type="submit">Play</button></div></form><p class="sektor-audiomack-status" role="status" aria-live="polite"></p><iframe class="sektor-audiomack-embed" title="Audiomack music player" allow="autoplay; encrypted-media; picture-in-picture" loading="lazy" hidden></iframe>';
const audiusSource = document.createElement('section');
audiusSource.className = 'sektor-audius-source';
audiusSource.hidden = true;
audiusSource.setAttribute('aria-label', 'Search and play music on Audius');
audiusSource.innerHTML = '<form class="sektor-audius-search"><label for="audiusSearch">Search Audius</label><div class="sektor-audius-search-row"><input id="audiusSearch" type="search" maxlength="120" autocomplete="off" placeholder="Song or artist"><button type="submit">Search</button></div></form><p class="sektor-audius-status" role="status" aria-live="polite">Search and play streamable Audius tracks with Sektor’s controls.</p><div class="sektor-audius-results" aria-label="Audius tracks"></div>';
const providerSwitch = document.createElement('div');
providerSwitch.className = 'sektor-music-providers';
providerSwitch.setAttribute('role', 'group');
providerSwitch.setAttribute('aria-label', 'Choose music service');
providerSwitch.innerHTML = '<button type="button" data-provider="audiomack" aria-pressed="true">Audiomack</button><button type="button" data-provider="audius" aria-pressed="false">Audius</button>';
const musicLayout = els.youtubePopup.querySelector('.sektor-music-layout');
musicLayout.before(providerSwitch, audiomackSource, audiusSource);
els.youtubePopup.classList.add('sektor-audio-popup');
const audiomackEmbed = audiomackSource.querySelector('.sektor-audiomack-embed');
const audiomackStatus = audiomackSource.querySelector('.sektor-audiomack-status');
const audiusSearchInput = audiusSource.querySelector('#audiusSearch');
const audiusStatus = audiusSource.querySelector('.sektor-audius-status');
const audiusResults = audiusSource.querySelector('.sektor-audius-results');

providerSwitch.addEventListener('click', event => {
  const button = event.target.closest('button[data-provider]');
  if (!button) return;
  const audiusSelected = button.dataset.provider === 'audius';
  audiomackSource.hidden = audiusSelected;
  audiusSource.hidden = !audiusSelected;
  providerSwitch.querySelectorAll('button').forEach(option => {
    option.setAttribute('aria-pressed', String(option === button));
  });
  if (audiusSelected) {
    audiomackEmbed.removeAttribute('src');
    audiomackEmbed.hidden = true;
  }
});

function addAudiusResult(track) {
  if (!track.id || !track.title || !track.user?.name || !track.is_streamable) return;
  const row = document.createElement('article');
  row.className = 'sektor-audius-result';
  const play = document.createElement('button');
  play.type = 'button';
  play.className = 'sektor-audius-result-play';
  const title = document.createElement('strong');
  title.textContent = track.title;
  const artist = document.createElement('span');
  artist.textContent = track.user.name;
  play.append(title, artist);
  row.appendChild(play);
  play.addEventListener('click', () => {
    audiomackEmbed.removeAttribute('src');
    audiomackEmbed.hidden = true;
    let index = sektorMusicTracks.findIndex(item => item.audiusId === String(track.id));
    if (index < 0) {
      index = sektorMusicTracks.length;
      sektorMusicTracks.push({
        name: track.title + ' · ' + track.user.name,
        url: 'https://api.audius.co/v1/tracks/' + encodeURIComponent(track.id) + '/stream?app_name=sektor_vus',
        source: 'Audius',
        audiusId: String(track.id)
      });
      renderMusicLibrary();
    }
    setMusicTrack(index, true);
    audiusStatus.textContent = 'Playing with Sektor’s controls.';
  });
  audiusResults.appendChild(row);
}

const audiusSourceSearch = audiusSource.querySelector('.sektor-audius-search');
audiusSourceSearch.addEventListener('submit', async event => {
  event.preventDefault();
  const query = audiusSearchInput.value.trim();
  if (query.length < 2) {
    audiusStatus.textContent = 'Enter at least two characters to search.';
    audiusSearchInput.focus();
    return;
  }
  const searchButton = audiusSourceSearch.querySelector('button');
  searchButton.disabled = true;
  audiusStatus.textContent = 'Searching Audius…';
  audiusResults.replaceChildren();
  try {
    const params = new URLSearchParams({query, app_name:'sektor_vus', limit:'20'});
    const response = await fetch('https://api.audius.co/v1/tracks/search?' + params);
    if (!response.ok) throw new Error('Audius search is unavailable right now.');
    const payload = await response.json();
    if (!Array.isArray(payload.data)) throw new Error(payload.message || 'Audius could not complete this search.');
    payload.data.forEach(addAudiusResult);
    const count = audiusResults.childElementCount;
    audiusStatus.textContent = count
      ? count + ' streamable tracks found. Select one to play it here.'
      : 'No streamable tracks found. Try another song or artist.';
  } catch (error) {
    audiusStatus.textContent = error.message || 'Could not search Audius. Check your connection and try again.';
  } finally {
    searchButton.disabled = false;
  }
});

audiomackSource.querySelector('.sektor-audiomack-embed-form').addEventListener('submit', event => {
  event.preventDefault();
  const input = audiomackSource.querySelector('#audiomackTrackUrl');
  let trackUrl;
  try {
    trackUrl = new URL(input.value.trim());
  } catch {
    audiomackStatus.textContent = 'Paste a valid Audiomack track link.';
    input.focus();
    return;
  }
  if (!['audiomack.com', 'www.audiomack.com'].includes(trackUrl.hostname.toLowerCase())) {
    audiomackStatus.textContent = 'Use a link from audiomack.com.';
    input.focus();
    return;
  }
  const parts = trackUrl.pathname.split('/').filter(Boolean);
  let embedPath = '';
  if (parts.length === 3 && ['song', 'playlist'].includes(parts[1])) {
    embedPath = '/embed/' + parts.join('/');
  } else if (parts.length === 4 && parts[0] === 'embed' && parts[1] === 'song') {
    embedPath = '/embed/' + parts[2] + '/song/' + parts[3];
  } else if (parts.length === 4 && parts[0] === 'embed' && ['song', 'playlist'].includes(parts[2])) {
    embedPath = '/' + parts.join('/');
  }
  if (!embedPath) {
    audiomackStatus.textContent = 'Paste a single-track or playlist URL from Audiomack.';
    input.focus();
    return;
  }
  sektorMusicAudio.pause();
  audiomackEmbed.src = new URL(embedPath, 'https://audiomack.com').href;
  audiomackEmbed.hidden = false;
  audiomackStatus.textContent = 'Playing in Sektor with Audiomack.';
});
function formatMusicTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  return Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
}
function renderMusicLibrary() {
  if (!sektorMusicTracksElement) return;
  sektorMusicTracksElement.replaceChildren();
  sektorMusicCount.textContent = sektorMusicTracks.length + (sektorMusicTracks.length === 1 ? ' track' : ' tracks');
  sektorMusicClear.disabled = sektorMusicTracks.length === 0;
  if (!sektorMusicTracks.length) {
    const empty = document.createElement('p');
    empty.className = 'sektor-music-empty';
    empty.textContent = 'Your added tracks will appear here.';
    sektorMusicTracksElement.appendChild(empty);
    return;
  }
  sektorMusicTracks.forEach((track, index) => {
    const row = document.createElement('div');
    row.className = 'sektor-music-row' + (index === sektorMusicIndex ? ' active' : '');
    const select = document.createElement('button');
    select.type = 'button';
    select.className = 'sektor-music-row-select';
    select.textContent = track.name;
    select.title = track.name;
    select.setAttribute('aria-current', index === sektorMusicIndex ? 'true' : 'false');
    select.onclick = () => setMusicTrack(index, true);
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'sektor-music-row-remove';
    remove.textContent = '×';
    remove.title = 'Remove ' + track.name;
    remove.setAttribute('aria-label', 'Remove ' + track.name);
    remove.onclick = () => removeMusicTrack(index);
    row.append(select, remove);
    sektorMusicTracksElement.appendChild(row);
  });
}
function updateMusicPlayButton() {
  const playing = !!(sektorMusicAudio && !sektorMusicAudio.paused);
  sektorMusicPlay.textContent = playing ? 'Ⅱ' : '▶';
  sektorMusicPlay.title = playing ? 'Pause' : 'Play';
  sektorMusicPlay.setAttribute('aria-label', playing ? 'Pause' : 'Play');
  $('youtubeTopStatus').textContent = playing ? 'Now playing' : sektorMusicIndex >= 0 ? 'Ready to play' : 'Open player';
}
function setMusicTrack(index, autoplay) {
  if (!sektorMusicTracks.length || index < 0 || index >= sektorMusicTracks.length) return;
  sektorMusicIndex = index;
  const track = sektorMusicTracks[index];
  sektorMusicAudio.src = track.url;
  sektorMusicAudio.load();
  sektorMusicName.textContent = track.name;
  sektorMusicStatus.textContent = (index + 1) + ' of ' + sektorMusicTracks.length + ' · ' + (track.source || 'Local file');
  sektorMusicElapsed.textContent = '0:00';
  sektorMusicDuration.textContent = '0:00';
  sektorMusicSeek.value = '0';
  renderMusicLibrary();
  if (autoplay) sektorMusicAudio.play().catch(error => {
    sektorMusicStatus.textContent = error.message || 'Playback was blocked. Press Play to try again.';
    updateMusicPlayButton();
  });
}
function playNextMusicTrack() {
  if (sektorMusicTracks.length) setMusicTrack((sektorMusicIndex + 1) % sektorMusicTracks.length, true);
}
function updateMusicRepeatButton() {
  const labels = {all:'Repeat all',one:'Repeat one',off:'Repeat off'};
  sektorMusicRepeat.textContent = sektorMusicRepeatMode === 'one' ? '↻¹' : '↻';
  sektorMusicRepeat.title = labels[sektorMusicRepeatMode];
  sektorMusicRepeat.setAttribute('aria-label', labels[sektorMusicRepeatMode]);
  sektorMusicRepeat.setAttribute('aria-pressed', String(sektorMusicRepeatMode !== 'off'));
  sektorMusicRepeat.classList.toggle('active', sektorMusicRepeatMode !== 'off');
}
function handleMusicEnded() {
  if (sektorMusicRepeatMode === 'one') {
    sektorMusicAudio.currentTime = 0;
    sektorMusicAudio.play().catch(error => {
      sektorMusicStatus.textContent = error.message || 'Could not repeat this track.';
      updateMusicPlayButton();
    });
  } else if (sektorMusicIndex < sektorMusicTracks.length - 1 || sektorMusicRepeatMode === 'all') {
    playNextMusicTrack();
  } else {
    updateMusicPlayButton();
  }
}
function removeMusicTrack(index) {
  const [removed] = sektorMusicTracks.splice(index, 1);
  if (!removed) return;
  const wasCurrent = index === sektorMusicIndex;
  if (wasCurrent) {
    sektorMusicAudio.pause();
    sektorMusicAudio.removeAttribute('src');
    sektorMusicAudio.load();
    if (removed.url && removed.url.startsWith('blob:')) URL.revokeObjectURL(removed.url);
    if (sektorMusicTracks.length) {
      sektorMusicIndex = Math.min(index, sektorMusicTracks.length - 1);
      setMusicTrack(sektorMusicIndex, false);
      sektorMusicStatus.textContent = 'Track removed. Press Play when ready.';
    } else {
      sektorMusicIndex = -1;
      sektorMusicName.textContent = 'Nothing playing';
      sektorMusicStatus.textContent = 'Add audio files from your device to begin.';
      sektorMusicElapsed.textContent = '0:00';
      sektorMusicDuration.textContent = '0:00';
      sektorMusicSeek.value = '0';
    }
  } else {
    if (removed.url && removed.url.startsWith('blob:')) URL.revokeObjectURL(removed.url);
    if (index < sektorMusicIndex) sektorMusicIndex -= 1;
  }
  renderMusicLibrary();
  updateMusicPlayButton();
}
function clearMusicLibrary() {
  sektorMusicAudio.pause();
  sektorMusicAudio.removeAttribute('src');
  sektorMusicAudio.load();
  sektorMusicTracks.forEach(track => {
    if (track.url && track.url.startsWith('blob:')) URL.revokeObjectURL(track.url);
  });
  sektorMusicTracks = [];
  sektorMusicIndex = -1;
  sektorMusicName.textContent = 'Nothing playing';
  sektorMusicStatus.textContent = 'Add audio files from your device to begin.';
  sektorMusicElapsed.textContent = '0:00';
  sektorMusicDuration.textContent = '0:00';
  sektorMusicSeek.value = '0';
  renderMusicLibrary();
  updateMusicPlayButton();
}
function addMusicFiles(files) {
  const selectedFiles = Array.from(files);
  const validFiles = selectedFiles.filter(file => {
    const extension = file.name.split('.').pop().toLowerCase();
    return file.type.startsWith('audio/') ||
      ((!file.type || file.type === 'application/octet-stream') &&
        ['aac','aif','aiff','flac','m4a','mid','midi','mp3','oga','ogg','opus','wav','weba','webm'].includes(extension));
  });
  const rejectedCount = selectedFiles.length - validFiles.length;
  if (rejectedCount) sektorMusicStatus.textContent = rejectedCount + ' file' + (rejectedCount === 1 ? ' was' : 's were') + ' skipped because it is not recognized as audio.';
  if (!validFiles.length) {
    if (rejectedCount) return;
    sektorMusicStatus.textContent = 'Choose one or more audio files.';
    return;
  }
  const firstNewTrack = sektorMusicTracks.length;
  validFiles.forEach(file => {
    const relativePath = file.webkitRelativePath || '';
    const name = relativePath.split('/').slice(1).join('/') || file.name;
    sektorMusicTracks.push({name, url:URL.createObjectURL(file)});
  });
  renderMusicLibrary();
  if (sektorMusicIndex < 0) {
    setMusicTrack(firstNewTrack, true);
  } else if (!rejectedCount) {
    sektorMusicStatus.textContent = validFiles.length + ' track' + (validFiles.length === 1 ? '' : 's') + ' added to your library.';
  }
}

async function accountKey(identifier) {
  const clean = identifier.trim();
  const path = /^[0-9]{6}$/.test(clean) ? 'idIndex/' + clean : 'usernameIndex/' + clean.toLowerCase();
  const snap = await db.ref(path).get();
  return snap.exists() ? snap.val() : null;
}
async function auth() {
  const identifier = els.username.value.trim();
  const password = els.password.value;
  els.authError.textContent = '';
  els.authStatus.textContent = 'Connecting...';
  if (!identifier || password.length < 4) { els.authError.textContent = 'Enter a username/ID and a 4+ character password.'; return; }
  try {
    await ensureFirebaseAccess();
    if (signupMode) {
      const usernameKey = keyFor(identifier);
      if (!/^[a-zA-Z0-9_]{3,24}$/.test(identifier)) throw new Error('Username must use 3-24 letters, numbers, or underscores.');
      if ((await db.ref('usernameIndex/' + usernameKey).get()).exists()) throw new Error('That username is already taken.');
      const id = String(Math.floor(100000 + Math.random() * 899999));
      const userRef = db.ref('users').push();
      await db.ref().update({ ['users/' + userRef.key]: { username:identifier, id, password, friends:{}, serverTags:{}, boostedServers:{}, serverEmojis:{}, createdAt:firebase.database.ServerValue.TIMESTAMP }, ['usernameIndex/' + usernameKey]:userRef.key, ['idIndex/' + id]:userRef.key });
      state.user = { key:userRef.key, username:identifier, id, bio:'', profileCover:'gamer', displayName:identifier, pronouns:'', statusText:'', profileBanner:'', profileBannerPosition:'center', accentColor:'#65e6ad', cardColor:'#303642', profileLink:'', profilePrivate:false, cosmetics:[], equippedCosmetics:{ring:'',effect:'',name:'',banner:'',card:'',bio:'',emote:''}, membershipTier:'', boostedServers:{}, serverEmojis:{}, secretClaimed:false, shopCredits:500, sektorCredits:500, serverTags:{} };
    } else {
      const key = await accountKey(identifier);
      if (!key) throw new Error('No account found.');
      const snap = await db.ref('users/' + key).get();
      const user = snap.val();
      if (!user || user.password !== password) throw new Error('Incorrect password.');
      state.user = { key, username:user.username, id:user.id, avatar:user.avatar || '', bio:typeof user.bio==='string'?user.bio:'', profileCover:normalizeProfileCover(user.profileCover), ...profileCustomizationDefaults(user), serverTags:user.serverTags || {} };
    }
    localStorage.setItem('vusServersSession', JSON.stringify(state.user));
    const returnTo = new URLSearchParams(location.search).get('returnTo');
    if (returnTo === 'rally' || returnTo === 'drift-sim') {
      location.replace(returnTo === 'drift-sim' ? './drifting-sim-multiplayer.html' : './rally.html');
      return;
    }
    showApp();
  } catch (error) { els.authError.textContent = error.message || 'Could not sign in.'; } finally { els.authStatus.textContent = ''; }
}
async function ensureFirebaseAccess() {
  if (firebaseAuth.currentUser) return;
  try {
    await firebaseAuth.signInAnonymously();
  } catch (error) {
    console.error('[Sektor] Could not authenticate with the database.', error);
    throw new Error('Could not connect to the account service. Anonymous sign-in may need to be enabled in Firebase Authentication.');
  }
}
function initSektorCommandPalette() {
  const header=document.querySelector('.chat-header');
  if(!header||header.querySelector('#sektorCommandButton'))return;
  const button=document.createElement('button');
  button.id='sektorCommandButton';
  button.type='button';
  button.className='sektor-command-button';
  button.title='Open Sektor command menu (Ctrl/Cmd+K)';
  button.setAttribute('aria-label','Open Sektor command menu');
  button.textContent='⌘';
  const actions=$('chatHeaderActions');
  if(actions)actions.insertBefore(button,actions.firstChild);
  else header.insertBefore(button,header.querySelector('#savedMessagesToggle')||header.lastChild);
  button.addEventListener('click',openSektorCommandPalette);
  window.addEventListener('keydown',event=>{
    if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='k'){
      event.preventDefault();
      openSektorCommandPalette();
    }
  });
}
async function openGlobalOwnerControls() {
  if(!isGlobalOwner())return;
  els.modalTitle.textContent='Global owner controls';
  els.modalBody.innerHTML='<div class="global-owner-controls"><div class="global-owner-control-hero"><span>SEKTOR ABSOLUTE</span><strong>Global command panel</strong><small>Only this account can use these controls.</small></div><section><h3>Server status</h3><label>Invite code<input id="globalServerCode" class="modal-input" maxlength="20" placeholder="Server invite code"></label><div class="global-owner-control-actions"><button id="globalFreezeServer" class="modal-secondary" type="button">Freeze server</button><button id="globalUnfreezeServer" class="modal-secondary" type="button">Unfreeze server</button></div><small class="global-owner-control-help">Freeze mode prevents normal players from posting while staff and the global owner remain active.</small></section><section><h3>Member control</h3><label>Member username<input id="globalMemberUsername" class="modal-input" maxlength="24" placeholder="Member username"></label><div class="global-owner-control-actions"><button id="globalUnbanMember" class="modal-secondary" type="button">Unban member</button></div></section><section><h3>Danger zone</h3><label>Invite code<input id="globalDangerServerCode" class="modal-input" maxlength="20" placeholder="Server invite code"></label><div class="global-owner-control-actions"><button id="globalClearChannels" class="modal-secondary" type="button">Reset channels</button><button id="globalDeleteServer" class="modal-danger" type="button">Delete server</button></div></section><div id="globalOwnerControlsError" class="error"></div></div>';
  els.modal.hidden=false;
  const error=$('globalOwnerControlsError');
  $('globalUnbanMember').onclick=async()=>{
    const code=$('globalServerCode').value.trim().toUpperCase();
    const username=$('globalMemberUsername').value.trim();
    if(!code||!username){error.textContent='Enter a server code and member username.';return;}
    try{
      const memberKey=await accountKey(username);
      if(!memberKey)throw new Error('Account not found.');
      await db.ref('serverMeta/'+safe(code)+'/bans/'+safe(memberKey)).remove();
      error.textContent=username+' is unbanned from '+code+'.';
    }catch(controlError){error.textContent=controlError.message||'Could not unban member.';}
  };
  $('globalFreezeServer').onclick=async()=>{
    const code=$('globalServerCode').value.trim().toUpperCase();
    if(!code){error.textContent='Enter a server invite code.';return;}
    try{
      await db.ref('serverMeta/'+safe(code)).update({freezeMode:true,freezeUpdatedAt:firebase.database.ServerValue.TIMESTAMP});
      error.textContent=code+' is frozen.';
    }catch(controlError){error.textContent=controlError.message||'Could not freeze server.';}
  };
  $('globalUnfreezeServer').onclick=async()=>{
    const code=$('globalServerCode').value.trim().toUpperCase();
    if(!code){error.textContent='Enter a server invite code.';return;}
    try{
      await db.ref('serverMeta/'+safe(code)).update({freezeMode:false,freezeUpdatedAt:firebase.database.ServerValue.TIMESTAMP});
      error.textContent=code+' is active again.';
    }catch(controlError){error.textContent=controlError.message||'Could not unfreeze server.';}
  };
  $('globalClearChannels').onclick=async()=>{
    const code=$('globalDangerServerCode').value.trim().toUpperCase();
    if(!code){error.textContent='Enter a server invite code.';return;}
    if(!window.confirm('Reset channels for '+code+'?'))return;
    try{
      await db.ref('serverMeta/'+safe(code)+'/channels').set({
        general:{name:'general',type:'text',topic:'A place to talk.'},
        announcements:{name:'announcements',type:'announcement',topic:'Owner updates only.'},
        lounge:{name:'Lounge',type:'voice',topic:'Hang out together.'}
      });
      error.textContent='Channels reset for '+code+'.';
    }catch(controlError){error.textContent=controlError.message||'Could not reset channels.';}
  };
  $('globalDeleteServer').onclick=async()=>{
    const code=$('globalDangerServerCode').value.trim().toUpperCase();
    if(!code){error.textContent='Enter a server code.';return;}
    if(!window.confirm('Delete server '+code+' globally?'))return;
    try{
      await db.ref('serverMeta/'+safe(code)).remove();
      markServerDeleted(code);
      state.servers=state.servers.filter(server=>server.code!==code);
      renderServerRail();
      error.textContent='Server '+code+' deleted.';
    }catch(controlError){error.textContent=controlError.message||'Could not delete server.';}
  };
}
function openSektorCommandPalette() {
  const actions=[
    {label:'Open my profile',detail:'View or edit your profile',icon:'◉',run:openProfileModal},
    {label:'Open Sektor Shop',detail:'Browse animated profile cosmetics',icon:'◆',run:openSektorShop},
    {label:'Open friends',detail:'Friends and private messages',icon:'◎',run:()=>els.friendsBtn.click()},
    {label:'Create a server',detail:'Start a new Sektor community',icon:'＋',run:openCreateServerModal},
    {label:'Join a server',detail:'Enter an invite code',icon:'↗',run:()=>openJoinServerModal()},
    {label:'Open Sektor Hangout',detail:'Launch The Hollow',icon:'⛏',run:()=>{const link=$('hangoutPageLink');if(link)window.location.href=link.href;}},
    {label:'Search messages',detail:'Search the current conversation',icon:'⌕',run:()=>{if(typeof openChatSearch==='function')openChatSearch();else $('chatSearchToggle')?.click();}},
    {label:'Mark channels read',detail:'Clear unread channel badges',icon:'✓',run:markAllChannelsRead}
  ];
  if(isGlobalOwner()) actions.unshift({
    label:'Global owner controls',
    detail:'Credits, users, servers, bans, and global powers',
    icon:'◆',
    run:openGlobalOwnerControls
  });
  els.modalTitle.textContent='Sektor command menu';
  els.modalBody.innerHTML='<label class="sektor-command-search-label" for="sektorCommandSearch">Quick actions</label><input id="sektorCommandSearch" class="modal-input sektor-command-search" type="search" placeholder="Search actions…" autocomplete="off"><div id="sektorCommandResults" class="sektor-command-results"></div>';
  const input=$('sektorCommandSearch');
  const results=$('sektorCommandResults');
  const render=()=>{
    const query=input.value.trim().toLowerCase();
    const matches=actions.filter(action=>(action.label+' '+action.detail).toLowerCase().includes(query));
    results.replaceChildren();
    matches.forEach(action=>{
      const option=document.createElement('button');
      option.type='button';
      option.className='sektor-command-option';
      option.innerHTML='<span class="sektor-command-icon">'+esc(action.icon)+'</span><span><strong>'+esc(action.label)+'</strong><small>'+esc(action.detail)+'</small></span>';
      option.onclick=()=>{els.modal.hidden=true;action.run();};
      results.append(option);
    });
    if(!matches.length){
      const empty=document.createElement('div');
      empty.className='sektor-command-empty';
      empty.textContent='No matching actions.';
      results.append(empty);
    }
  };
  input.oninput=render;
  input.onkeydown=event=>{
    if(event.key==='Enter'){
      const first=results.querySelector('.sektor-command-option');
      if(first)first.click();
    }
  };
  els.modal.hidden=false;
  render();
  input.focus();
}
function initSektorShop() {
  const button=$('sektorShopBtn');
  if(button&&!button.dataset.bound){
    button.dataset.bound='true';
    button.addEventListener('click',openSektorShop);
  }
}
function localShopStateKey() {
  return state.user?.key?'vusSektorLocalShop_'+safe(state.user.key):'';
}
function loadLocalShopState() {
  const key=localShopStateKey();
  if(!key)return {};
  try{
    const saved=JSON.parse(localStorage.getItem(key)||'{}');
    return saved&&typeof saved==='object'?saved:{};
  }catch(error){
    return {};
  }
}
function saveLocalShopState(patch) {
  const key=localShopStateKey();
  if(!key)return;
  const current=loadLocalShopState();
  localStorage.setItem(key,JSON.stringify({...current,...patch}));
}
function applyLocalShopState() {
  const saved=loadLocalShopState();
  if(!state.user||!saved||typeof saved!=='object')return;
  if(Number.isFinite(Number(saved.shopCredits)))state.user.shopCredits=Math.max(0,Math.floor(Number(saved.shopCredits)));
  if(Number.isFinite(Number(saved.sektorCredits)))state.user.sektorCredits=Math.max(0,Math.floor(Number(saved.sektorCredits)));
  if(Array.isArray(saved.cosmetics))state.user.cosmetics=[...new Set(saved.cosmetics)];
  if(['spark','pulse','nova'].includes(saved.membershipTier))state.user.membershipTier=saved.membershipTier;
  if(saved.equippedCosmetics&&typeof saved.equippedCosmetics==='object'){
    state.user.equippedCosmetics={...profileCustomizationDefaults(state.user).equippedCosmetics,...saved.equippedCosmetics};
  }
}
async function syncShopStateFromFirebase() {
  if(!state.user?.key)return;
  try{
    const snapshot=await db.ref('users/'+safe(state.user.key)).get();
    const user=snapshot.val();
    if(!user||typeof user!=='object')return;
    const defaults=profileCustomizationDefaults({...state.user,...user});
    Object.assign(state.user,defaults,{
      shopCredits:Number.isFinite(Number(user.shopCredits))?Math.max(0,Math.floor(Number(user.shopCredits))):(Number.isFinite(Number(state.user.shopCredits))?state.user.shopCredits:500),
      sektorCredits:Number.isFinite(Number(user.sektorCredits))?Math.max(0,Math.floor(Number(user.sektorCredits))):
        (Number.isFinite(Number(user.shopCredits))?Math.max(0,Math.floor(Number(user.shopCredits))):(Number.isFinite(Number(state.user.sektorCredits))?state.user.sektorCredits:500)),
      membershipTier:['spark','pulse','nova'].includes(user.membershipTier)?user.membershipTier:(state.user.membershipTier||''),
      boostedServers:user.boostedServers&&typeof user.boostedServers==='object'?user.boostedServers:(state.user.boostedServers||{}),
      serverEmojis:user.serverEmojis&&typeof user.serverEmojis==='object'?user.serverEmojis:(state.user.serverEmojis||{}),
      secretClaimed:user.secretClaimed===true||(state.user.secretClaimed===true),
      cosmetics:Array.isArray(user.cosmetics)?sektorCosmetics.filter(item=>user.cosmetics.includes(item.id)).map(item=>item.id):(state.user.cosmetics||[]),
      equippedCosmetics:defaults.equippedCosmetics
    });
    applyLocalShopState();
  }catch(error){
    console.warn('[Sektor] Could not refresh Shop inventory.',error);
  }
}
function persistShopSession() {
  if(!state.user)return;
  localStorage.setItem('vusServersSession',JSON.stringify(state.user));
}
function shopCartStorageKey() {
  return state.user?'vusSektorShopCart_'+safe(state.user.key):'vusSektorShopCart_guest';
}
function wishlistStorageKey(userKey=state.user?.key) {
  return userKey?'vusSektorWishlist_'+safe(userKey):'';
}
function loadShopCart() {
  try{
    const saved=JSON.parse(localStorage.getItem(shopCartStorageKey())||'[]');
    return Array.isArray(saved)?saved.filter(item=>item&&typeof item==='object'&&item.id):[];
  }catch(error){return [];}
}
function saveShopCart(items) {
  localStorage.setItem(shopCartStorageKey(),JSON.stringify(items));
}
function loadWishlist(userKey=state.user?.key) {
  if(!userKey)return [];
  try{
    const saved=JSON.parse(localStorage.getItem(wishlistStorageKey(userKey))||'[]');
    return Array.isArray(saved)?saved.filter(item=>item&&typeof item==='object'&&item.id):[];
  }catch(error){return [];}
}
function saveWishlist(items,userKey=state.user?.key) {
  if(!userKey)return;
  localStorage.setItem(wishlistStorageKey(userKey),JSON.stringify(items));
  if(state.user?.key===userKey)state.user.wishlist=items;
}
function resizeEmojiImage(source) {
  return new Promise((resolve,reject)=>{
    const image=new Image();
    image.onload=()=>{
      const canvas=document.createElement('canvas');
      canvas.width=32;
      canvas.height=32;
      const context=canvas.getContext('2d');
      if(!context){reject(new Error('Emoji resizing is unavailable.'));return;}
      context.clearRect(0,0,32,32);
      const side=Math.min(image.naturalWidth,image.naturalHeight);
      const sx=(image.naturalWidth-side)/2;
      const sy=(image.naturalHeight-side)/2;
      context.drawImage(image,sx,sy,side,side,0,0,32,32);
      resolve(canvas.toDataURL('image/png'));
    };
    image.onerror=()=>reject(new Error('Could not load the emoji image.'));
    image.src=source;
  });
}
async function createGiftCode(amount) {
  if(!isGlobalOwner())throw new Error('Only the global owner can create gift codes.');
  const response=await fetch('/api/gift-codes/create',{
    method:'POST',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify({userKey:state.user.key,amount:Number(amount)})
  });
  const result=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(result.error||'Could not create gift code.');
  if(!result.code)throw new Error('The server did not return a gift code.');
  return result.code;
}
async function redeemGiftCode(rawCode) {
  if(!state.user)throw new Error('Sign in before redeeming a gift code.');
  const response=await fetch('/api/gift-codes/redeem',{
    method:'POST',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify({userKey:state.user.key,username:state.user.username,code:String(rawCode||'').trim()})
  });
  const result=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(result.error||'Could not redeem gift code.');
  const amount=Number(result.amount||0);
  if(amount>0){
    const next=Number(result.balance||0);
    state.user.shopCredits=next;
    state.user.sektorCredits=next;
    persistShopSession();
  }
  return amount;
}
async function loadGiftCodeHistory() {
  const history=$('giftCodeHistory');
  if(!history||!isGlobalOwner())return;
  try{
    const response=await fetch('/api/gift-codes/list?userKey='+encodeURIComponent(state.user.key));
    const result=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(result.error||'Could not load gift codes.');
    const entries=Array.isArray(result.codes)?result.codes.slice().sort((a,b)=>Number(b.createdAt||0)-Number(a.createdAt||0)):[];
    history.replaceChildren();
    if(!entries.length){
      history.innerHTML='<small>No gift codes created yet.</small>';
      return;
    }
    entries.slice(0,20).forEach(entry=>{
      const row=document.createElement('div');
      row.className='sektor-gift-history-row';
      row.innerHTML='<div><strong>'+esc(entry.code||'Gift code')+'</strong><small>'+Number(entry.amount||0).toLocaleString()+' credits · '+(entry.redeemed?'Redeemed':'Available')+'</small></div>';
      if(!entry.redeemed){
        const copy=document.createElement('button');
        copy.type='button';
        copy.textContent='Copy';
        copy.onclick=async()=>{
          try{await navigator.clipboard.writeText(entry.code||'');$('modalError').textContent='Gift code copied.';}
          catch(error){$('modalError').textContent='Clipboard unavailable.';}
        };
        row.append(copy);
      }
      history.append(row);
    });
  }catch(error){
    history.innerHTML='<small>Could not load gift code history.</small>';
  }
}
async function startCreditPurchase(pack) {
  const error=$('modalError');
  if(!state.user){if(error)error.textContent='Sign in before buying credits.';return;}
  if(error)error.textContent='Opening secure checkout…';
  try{
    const response=await fetch('/api/payments/create-checkout-session',{
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({
        packageId:pack.id,
        credits:pack.credits,
        price:pack.price,
        userKey:state.user.key,
        origin:window.location.origin
      })
    });
    const result=await response.json().catch(()=>({}));
    if(!response.ok) throw new Error(result.error||'Secure checkout is unavailable.');
    if(!result.url) throw new Error('The payment provider did not return a checkout link.');
    window.location.assign(result.url);
  }catch(purchaseError){
    if(error)error.textContent=purchaseError.message||'Could not open checkout.';
  }
}
async function verifyCreditPurchase() {
  const params=new URLSearchParams(location.search);
  const sessionId=params.get('session_id');
  if(!params.has('shop')||params.get('shop')!=='paid'||!sessionId||!state.user)return;
  try{
    const response=await fetch('/api/payments/verify-session?session_id='+encodeURIComponent(sessionId)+'&user_key='+encodeURIComponent(state.user.key));
    const result=await response.json().catch(()=>({}));
    if(!response.ok) throw new Error(result.error||'The payment could not be verified.');
    showError('Payment verification requires a trusted backend ledger. No credits were changed.');
  }catch(error){
    showError(error.message||'Could not verify payment.');
  }finally{
    const clean=new URL(location.href);
    clean.searchParams.delete('shop');
    clean.searchParams.delete('session_id');
    history.replaceState({},'',clean.pathname+clean.search+clean.hash);
  }
}
async function openSektorShop() {
  if(!state.user)return;
  await Promise.race([
    syncShopStateFromFirebase(),
    new Promise(resolve=>window.setTimeout(resolve,2500))
  ]);
  applyLocalShopState();
  Object.assign(state.user,profileCustomizationDefaults(state.user));
  const modalCard=els.modal.querySelector('.modal-card');
  modalCard?.classList.remove('sektor-profile-modal','sektor-server-setup-modal','sektor-server-settings-modal','sektor-server-join-modal');
  modalCard?.classList.add('sektor-shop-modal');
  let shopCart=loadShopCart();
  const categories=['Featured','Avatar ring','Profile effect','Name effect','Banner effect','Card theme','Bio style','Profile emote','Membership','Buy Credits','Owned','Cart'];
  if(isGlobalOwner())categories.splice(categories.length-1,0,'Gift Codes');
  els.modalTitle.textContent='Sektor Shop';
  els.modalBody.innerHTML='<header class="sektor-shop-hero"><div><span>SEKTOR / BLACK LABEL</span><strong>Build your identity.</strong><small>Animated profile decorations, custom effects, and a shop that feels like your world.</small></div><b>01</b></header><div id="sektorShopCartDock" class="sektor-shop-cart-dock"><div><span>YOUR CART</span><strong id="sektorShopCartCount">0 items</strong><small id="sektorShopCartTotal">0 ◆</small></div><button id="sektorShopViewCart" type="button">View cart</button><button id="sektorShopQuickCheckout" type="button" disabled>Checkout <b aria-hidden="true">↗</b></button></div><div class="sektor-shop-heading"><div><span>SEKTOR CREDITS</span><strong>Cosmetics</strong><small>Animated profile decorations · Sektor Credits · Sektorium unaffected</small></div><span class="sektor-shop-balance"><b id="sektorCredits">'+state.user.shopCredits+'</b><span class="sektor-credit-symbol" aria-label="Sektor Credits">◆</span></span></div><div class="sektor-gift-redeem"><label for="sektorGiftCode">Gift code</label><div><input id="sektorGiftCode" type="text" maxlength="32" autocomplete="off" placeholder="SKT-XXXX-XXXX"><button id="sektorGiftRedeem" type="button">Redeem code</button></div></div><div class="sektor-shop-tools"><label for="sektorShopSearch">Search<input id="sektorShopSearch" type="search" maxlength="40" placeholder="Search cosmetics"></label><label for="sektorShopSort">Sort<select id="sektorShopSort"><option value="featured">Featured</option><option value="price-low">Price: low to high</option><option value="price-high">Price: high to low</option><option value="name">Name</option></select></label></div><div id="sektorShopTabs" class="sektor-shop-tabs"></div><div id="sektorShopGrid" class="sektor-shop-grid"></div><div id="modalError" class="error"></div>';
  els.modalBody.scrollTop=0;
  modalCard.scrollTop=0;
  modalCard?.scrollTo?.({top:0,left:0,behavior:'instant'});
  const shopPreviewVisual=item=>{
    const category=item.category==='Avatar ring'?'ring':
      item.category==='Profile effect'?'effect':
      item.category==='Name effect'?'name':
      item.category==='Banner effect'?'banner':
      item.category==='Card theme'?'card':
      item.category==='Bio style'?'bio':'emote';
    const preview=item.preview||'';
    const uid='shop_'+safe(item.id);
    const name=esc(item.name);
    const ringColors={
      'ring-mint':'#65e6ad,#dffff1,#0f9f78',
      'ring-aurora':'#65e6ad,#66e7dc,#79a9ff,#d59cff',
      'ring-cosmic':'#f4d38a,#c49cff,#6ba4ff,#1a1b40',
      'ring-rose':'#ff86ac,#ffd0e0,#b44272',
      'ring-cobalt':'#72a4ff,#d0e4ff,#3156aa',
      'ring-gold':'#ffd66b,#fff1ad,#b57d20',
      'ring-void':'#090d0f,#a970ff,#4a1f82',
      'ring-rainbow':'#ff4d88,#ffb84d,#65e6ad,#4dc7ff,#8d72ff,#ef79c7'
    };
    const ringPalette=item.id==='ring-supernova'
      ?'#fff,#ffd66b,#ff4d88,#65e6ad,#4dc7ff,#8d72ff,#fff'
      :item.id==='ring-emerald'
        ?'#071c12,#65e6ad,#dfffee,#0f9f78,#071c12'
        :(ringColors[preview]||'#65e6ad,#dffff1,#0f9f78');
    const ringStops=ringPalette.split(',').map((color,index,colors)=>
      '<stop offset="'+(index/(colors.length-1))+'" stop-color="'+color+'"/>').join('');
    const effectScene={
      'effect-sparkles':'<g class="shop-particles"><circle cx=\"35\" cy=\"40\" r=\"3\"/><circle cx=\"245\" cy=\"52\" r=\"2\"/><path d=\"M55 140l5-10 5 10-5 10z\"/><path d=\"M220 120l7-14 7 14-7 14z\"/></g>',
      'effect-glitch':'<g class="shop-glitch"><rect class="shop-glitch-a" x="24" y="42" width="252" height="12"/><rect class="shop-glitch-b" x="48" y="70" width="205" height="7"/><rect class="shop-glitch-c" x="68" y="98" width="160" height="13"/><rect class="shop-glitch-d" x="32" y="126" width="238" height="5"/><path d="M28 53h244M60 78h180M82 105h132M40 131h212" class="shop-glitch-lines"/></g>',
      'effect-pulse':'<g class=\"shop-pulse\"><circle cx=\"150\" cy=\"95\" r=\"36\"/><circle cx=\"150\" cy=\"95\" r=\"52\"/><circle cx=\"150\" cy=\"95\" r=\"68\"/></g>',
      'effect-hearts':'<g class=\"shop-hearts\"><path d=\"M65 70c-17-22-42 8 0 34 42-26 17-56 0-34z\"/><path d=\"M235 60c-13-17-32 6 0 26 32-20 13-43 0-26z\"/><path d=\"M190 125c-10-13-25 5 0 20 25-15 10-33 0-20z\"/></g>',
      'effect-lightning':'<path class=\"shop-bolt\" d=\"M165 24l-55 78h40l-25 68 70-94h-43z\"/>',
      'effect-bubbles':'<g class=\"shop-bubbles\"><circle cx=\"50\" cy=\"62\" r=\"14\"/><circle cx=\"245\" cy=\"88\" r=\"9\"/><circle cx=\"82\" cy=\"140\" r=\"7\"/><circle cx=\"215\" cy=\"145\" r=\"18\"/></g>',
      'effect-comet':'<g class=\"shop-comet\"><path d=\"M28 150C92 128 126 92 183 48\"/><circle cx=\"194\" cy=\"39\" r=\"14\"/><circle cx=\"222\" cy=\"24\" r=\"4\"/></g>',
      'effect-snow':'<g class=\"shop-snow\"><path d=\"M45 45l18 10-18 10m18-10H27m9-9-9 9 9 9\"/><path d=\"M240 65l14 8-14 8m14-8h-28m7-7-7 7 7 7\"/><circle cx=\"100\" cy=\"135\" r=\"4\"/><circle cx=\"218\" cy=\"132\" r=\"3\"/></g>',
      'effect-nova':'<g class=\"shop-nova\"><circle cx=\"150\" cy=\"95\" r=\"15\"/><path d=\"M150 30v130M85 95h130M104 49l92 92M196 49l-92 92\"/></g>',
      'effect-aurora':'<g class=\"shop-aurora\"><path d=\"M20 142C65 46 94 154 144 72s74 76 136-28\"/><path d=\"M24 158c54-76 89 21 130-39s77 49 127-20\"/></g>'
    };
    const nameText={
      'name-rainbow':'PRISM',
      'name-glow':'LUNAR',
      'name-neon':'NEON',
      'name-chrome':'CHROME',
      'name-gold':'GOLD',
      'name-gradient':'NOVA',
      'name-ice':'ICE',
      'name-starlight':'STARLIGHT',
      'name-ember':'EMBER'
    }[preview]||name.slice(0,8).toUpperCase();
    const nameStyle={
      'name-rainbow':'fill:#65e6ad;filter:drop-shadow(4px 0 #ff4d88) drop-shadow(-4px 0 #4dc7ff)',
      'name-glow':'fill:#f0f3ff;filter:drop-shadow(0 0 8px #79a9ff) drop-shadow(0 0 22px rgba(121,169,255,.72))',
      'name-neon':'fill:#73faff;filter:drop-shadow(0 0 8px #73faff) drop-shadow(0 0 22px #8d72ff)',
      'name-chrome':'fill:#dce2ea;filter:drop-shadow(0 3px #5d6470)',
      'name-gold':'fill:#ffd66b;filter:drop-shadow(0 3px #b57d20) drop-shadow(0 0 16px rgba(255,214,107,.62))',
      'name-gradient':'fill:#65e6ad;filter:drop-shadow(4px 0 #ff86ac) drop-shadow(-4px 0 #79a9ff)',
      'name-ice':'fill:#dffaff;filter:drop-shadow(0 0 12px #86d8ff)',
      'name-starlight':'fill:#efffff;filter:drop-shadow(0 0 10px #86d8ff) drop-shadow(0 0 28px rgba(186,235,255,.72))',
      'name-ember':'fill:#ffb84d;filter:drop-shadow(0 3px #b57d20) drop-shadow(0 0 24px rgba(255,138,76,.52))'
    }[preview]||'fill:#f1f4ef';
    const svg={
      ring:'<svg viewBox="0 0 300 190" role="img" aria-label="'+name+' avatar ring preview"><defs><linearGradient id="'+uid+'" x1="0" x2="1">'+ringStops+'</linearGradient><filter id="'+uid+'_glow"><feGaussianBlur stdDeviation="5" result="blur"/><feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge></filter></defs><ellipse cx="150" cy="95" rx="112" ry="55" fill="none" stroke="rgba(255,255,255,.10)" stroke-width="2" stroke-dasharray="5 9"/><ellipse cx="150" cy="95" rx="92" ry="72" fill="none" stroke="rgba(255,255,255,.06)" stroke-width="2"/><circle cx="150" cy="95" r="67" fill="none" stroke="rgba(255,255,255,.08)" stroke-width="18"/><circle cx="150" cy="95" r="67" fill="none" stroke="url(#'+uid+')" stroke-width="18" stroke-linecap="round" filter="url(#'+uid+'_glow)"/><circle cx="150" cy="95" r="42" fill="#090d0f" stroke="rgba(255,255,255,.12)"/><circle cx="150" cy="80" r="12" fill="#dfffee"/><path d="M122 118c5-20 17-31 28-31s23 11 28 31v18h-56z" fill="#dfffee" opacity=".86"/><circle cx="61" cy="69" r="5" fill="#fff"/><circle cx="240" cy="128" r="4" fill="#65e6ad"/>'+ (item.id==='ring-supernova'?'<ellipse cx="150" cy="95" rx="125" ry="82" fill="none" stroke="#fff" stroke-width="2" stroke-dasharray="2 13" opacity=".72"/><path d="M150 20l7 54 40-37-28 48 63-10-59 24 58 25-63-11 29 48-41-37-7 54-7-54-41 37 29-48-63 11 58-25-58-24 63 10-28-48 40 37z" fill="none" stroke="#ffd66b" stroke-width="2" opacity=".62"/><circle cx="150" cy="95" r="13" fill="#fff" filter="url(#'+uid+'_glow)"/><circle cx="30" cy="74" r="3" fill="#ff4d88"/><circle cx="268" cy="56" r="4" fill="#4dc7ff"/><circle cx="246" cy="160" r="3" fill="#ffd66b"/>':item.id==='ring-emerald'?'<ellipse cx="150" cy="95" rx="124" ry="82" fill="none" stroke="#65e6ad" stroke-width="2" stroke-dasharray="18 11" opacity=".58"/><path d="M86 95c18-68 110-68 128 0-18 68-110 68-128 0z" fill="none" stroke="#dfffee" stroke-width="3" opacity=".72"/><circle cx="150" cy="95" r="11" fill="#65e6ad" opacity=".82"/><path d="M54 95h192" stroke="#65e6ad" stroke-width="1" stroke-dasharray="3 8" opacity=".45"/>':item.id==='ring-mint'?'<ellipse cx="150" cy="95" rx="84" ry="84" fill="none" stroke="#65e6ad" stroke-width="3" stroke-dasharray="9 7" opacity=".62"/><circle cx="150" cy="95" r="27" fill="none" stroke="#dfffee" stroke-width="2" opacity=".72"/><circle cx="150" cy="95" r="5" fill="#65e6ad"/>':'<path d="M150 38l4 9 9 4-9 4-4 9-4-9-9-4 9-4z" fill="#fff" opacity=".8"/>')+'</svg>',
      effect:'<svg viewBox="0 0 300 190" role="img" aria-label="'+name+' profile effect preview"><defs><radialGradient id="'+uid+'"><stop stop-color="#65e6ad" stop-opacity=".34"/><stop offset="1" stop-color="#090d0f" stop-opacity="0"/></radialGradient></defs><rect width="300" height="190" fill="#090d0f"/><circle cx="150" cy="95" r="82" fill="url(#'+uid+')"/><circle cx="150" cy="95" r="24" fill="#1c2628"/><path d="M122 95c0-18 12-32 28-32s28 14 28 32v42h-56z" fill="#2e3a3c"/><path d="M109 150h82" stroke="#65e6ad" stroke-width="3" opacity=".55"/>'+ (effectScene[preview]||effectScene['effect-sparkles'])+'</svg>',
      name:'<svg viewBox="0 0 300 190" role="img" aria-label="'+name+' name effect preview"><defs><linearGradient id="'+uid+'_name" x1="0" x2="1"><stop stop-color="#65e6ad"/><stop offset=".5" stop-color="#f1f4ef"/><stop offset="1" stop-color="#65e6ad"/></linearGradient></defs><rect width="300" height="190" fill="#090d0f"/><path d="M24 30h252" stroke="rgba(255,255,255,.08)"/><path d="M42 124h216" stroke="rgba(101,230,173,.16)" stroke-width="2"/><text x="150" y="105" text-anchor="middle" class="shop-name-text shop-name-'+esc(preview)+'" style="'+nameStyle+'">'+esc(nameText)+'</text><path d="M54 128h192" stroke="url(#'+uid+'_name)" stroke-width="2" opacity=".70"/><text x="150" y="151" text-anchor="middle" class="shop-name-label">'+name+'</text><circle cx="38" cy="128" r="3" fill="#65e6ad"/><circle cx="262" cy="128" r="3" fill="#65e6ad"/></svg>',
      banner:'<svg viewBox="0 0 300 190" role="img" aria-label="'+name+' banner preview"><defs><linearGradient id="'+uid+'" x1="0" x2="1"><stop stop-color="#172858"/><stop offset=".55" stop-color="#7c3e87"/><stop offset="1" stop-color="#d05d91"/></linearGradient></defs><rect width="300" height="190" fill="url(#'+uid+')"/><g class="shop-banner-detail">'+(preview==='banner-stars'?'<circle cx="42" cy="38" r="2"/><circle cx="92" cy="58" r="3"/><circle cx="145" cy="36" r="2"/><circle cx="205" cy="70" r="3"/><circle cx="258" cy="42" r="2"/><path d="M28 126l62-54 48 35 48-64 62 76 52-42v113H0z"/><path d="M35 18l28 54M115 10l22 58M202 18l18 55" class="shop-star-trails"/>':preview==='banner-rgb'?'<path d="M0 85C54 35 92 132 146 76s84 60 154-14"/><path d="M0 116c68-54 104 35 158-19s86 50 142-10"/><path d="M0 145c65-34 107 21 158-22s82 39 142-6"/><circle cx="35" cy="48" r="5"/><circle cx="260" cy="42" r="5"/>':preview==='banner-sunset'?'<circle cx="220" cy="82" r="42"/><path d="M0 138l60-48 44 34 48-61 74 75 74-48v100H0z"/><path d="M0 154h300" class="shop-sunset-line"/>':preview==='banner-ocean'?'<path d="M0 126c48-28 72 28 124 0s74 30 176-10v74H0z"/><path d="M0 142c50-24 84 20 132-4s78 24 168-16" class="shop-ocean-line"/>':preview==='banner-city'?'<path d="M0 143h36v-64h28v64h30V54h42v89h24V82h38v61h30V36h32v107h40v47H0z"/><g class="shop-city-lights"><rect x="49" y="92" width="5" height="5"/><rect x="145" y="72" width="5" height="5"/><rect x="208" y="98" width="5" height="5"/><rect x="258" y="52" width="5" height="5"/></g>':preview==='banner-forest'?'<path d="M0 154l45-84 42 84 44-112 50 112 40-91 39 91 40-62 40 62v36H0z"/><circle cx="235" cy="54" r="16" class="shop-forest-moon"/>':preview==='banner-aurora'?'<path d="M-20 138C54 58 86 170 150 83s80 42 172-36"/><path d="M-10 159c77-76 102 18 158-51s91 34 160-25"/>':'<circle cx="48" cy="48" r="2"/><circle cx="88" cy="72" r="3"/><circle cx="145" cy="38" r="2"/><circle cx="205" cy="68" r="3"/><circle cx="255" cy="42" r="2"/><path d="M0 154l58-42 52 30 56-59 62 71 72-46v82H0z"/>')+'</g><text x="22" y="166" class="shop-preview-label">'+name+'</text></svg>',
      card:'<svg viewBox="0 0 300 190" role="img" aria-label="'+name+' profile card preview"><rect width="300" height="190" fill="#090d0f"/><rect x="42" y="26" width="216" height="138" rx="15" class="shop-card-shell shop-card-'+esc(preview)+'"/><rect x="42" y="26" width="216" height="44" rx="15" class="shop-card-cover shop-card-cover-'+esc(preview)+'"/><circle cx="82" cy="91" r="24" class="shop-card-avatar shop-card-avatar-'+esc(preview)+'"/><rect x="116" y="82" width="96" height="9" rx="4" class="shop-card-line"/><rect x="116" y="101" width="66" height="6" rx="3" class="shop-card-line muted"/><rect x="64" y="126" width="169" height="7" rx="3" class="shop-card-line muted"/><rect x="64" y="142" width="126" height="6" rx="3" class="shop-card-line muted"/><path d="M54 160h192" class="shop-card-detail"/><text x="150" y="176" text-anchor="middle" class="shop-preview-label">'+name+'</text></svg>',
      bio:'<svg viewBox="0 0 300 190" role="img" aria-label="'+name+' bio style preview"><rect width="300" height="190" fill="#090d0f"/><rect x="34" y="24" width="232" height="142" rx="14" class="shop-bio-shell shop-bio-'+esc(preview)+'"/><text x="58" y="55" class="shop-bio-title">ABOUT ME</text><path d="M58 74h176M58 94h154M58 114h182M58 134h116" class="shop-bio-line"/><circle cx="225" cy="137" r="11" class="shop-bio-dot"/><path d="M48 150h204" class="shop-bio-detail"/><text x="150" y="176" text-anchor="middle" class="shop-preview-label">'+name+'</text></svg>',
      emote:'<svg viewBox="0 0 300 190" role="img" aria-label="'+name+' emote preview"><defs><radialGradient id="'+uid+'\"><stop stop-color=\"#65e6ad\" stop-opacity=\".22\"/><stop offset=\"1\" stop-color=\"#090d0f\" stop-opacity=\"0\"/></radialGradient></defs><rect width=\"300\" height=\"190\" fill=\"#090d0f\"/><circle cx=\"150\" cy=\"95\" r=\"82\" fill=\"url(#'+uid+')\"/><g class=\"shop-emote-body\">'+(preview==='emote-dragon'?'<path d=\"M75 118c18-32 53-50 84-42 25 7 48 30 64 52-24-13-42-12-60 2-16-22-40-33-88-12z\"/><path d=\"M86 114l-38-28 15 55 35-12M214 112l42-30-18 58-34-15\"/><circle cx=\"128\" cy=\"99\" r=\"5\"/><circle cx=\"178\" cy=\"99\" r=\"5\"/><path d=\"M142 117l8 7 8-7\"/>':preview==='emote-ghost'?'<path d=\"M95 142V85c0-38 24-60 55-60s55 22 55 60v57l-20-18-18 18-17-18-18 18-18-18z\"/><circle cx=\"129\" cy=\"83\" r=\"7\"/><circle cx=\"171\" cy=\"83\" r=\"7\"/>':preview==='emote-fire'?'<path d=\"M150 22c16 35-12 47 11 72 17 18 45 38 23 71-15 22-55 25-80 4-30-26-22-61 4-84 2 29 14 37 25 47-5-40 14-54 17-110z\"/>':preview==='emote-cat'?'<path d=\"M92 136V87l-20-35 43 17c23-9 47-9 70 0l43-17-20 35v49c-31 20-85 20-116 0z\"/><circle cx=\"126\" cy=\"103\" r=\"7\"/><circle cx=\"174\" cy=\"103\" r=\"7\"/><path d=\"M142 120h16l-8 8z\"/>':'<path d=\"M96 131l21-78 33 35 33-35 21 78-54-18z\"/><circle cx=\"132\" cy=\"94\" r=\"6\"/><circle cx=\"168\" cy=\"94\" r=\"6\"/>')+'</g><text x=\"150\" y=\"174\" text-anchor=\"middle\" class=\"shop-preview-label\">'+name+'</text></svg>'
    };
    const renderCode=String(item.id||'ITEM').replace(/[^a-z0-9]/gi,'').slice(-3).toUpperCase()||'01';
    return '<div class="sektor-shop-render render-'+esc(category)+' preview-'+esc(preview)+' item-'+esc(item.id)+'"><i class="sektor-shop-render-floor" aria-hidden="true"></i><i class="sektor-shop-render-orbit" aria-hidden="true"></i><span class="sektor-shop-render-index">'+esc(renderCode)+'</span><div class="sektor-shop-visual is-'+esc(category)+' preview-'+esc(preview)+' item-'+esc(item.id)+'">'+(svg[category]||svg.emote)+'</div><span class="sektor-shop-render-label">'+esc(item.name.toUpperCase())+'</span></div>';
  };
  const giftInput=$('sektorGiftCode');
  const giftButton=$('sektorGiftRedeem');
  if(giftInput&&giftButton){
    giftInput.addEventListener('keydown',event=>{
      if(event.key==='Enter'){event.preventDefault();giftButton.click();}
    });
    giftButton.onclick=async()=>{
      giftButton.disabled=true;
      try{
        const amount=await redeemGiftCode(giftInput.value);
        giftInput.value='';
        $('modalError').textContent='Gift code redeemed: +'+amount.toLocaleString()+' Sektor Credits.';
        const balance=$('sektorCredits');
        if(balance)balance.textContent=String(state.user.shopCredits||0);
      }catch(error){
        $('modalError').textContent=error.message||'Could not redeem gift code.';
      }finally{
        giftButton.disabled=false;
      }
    };
  }
  const tabs=$('sektorShopTabs');
  const grid=$('sektorShopGrid');
  const search=$('sektorShopSearch');
  const sort=$('sektorShopSort');
  const cartDock=$('sektorShopCartDock');
  const cartCount=$('sektorShopCartCount');
  const cartTotal=$('sektorShopCartTotal');
  const viewCart=$('sektorShopViewCart');
  const quickCheckout=$('sektorShopQuickCheckout');
  const showShopToast=(message)=>{
    modalCard?.querySelector('.sektor-shop-toast')?.remove();
    const toast=document.createElement('div');
    toast.className='sektor-shop-toast';
    toast.innerHTML='<span aria-hidden="true">◆</span><div><strong>SEKTOR SHOP</strong><small>'+esc(message)+'</small></div>';
    modalCard?.append(toast);
    requestAnimationFrame(()=>toast.classList.add('is-visible'));
    window.setTimeout(()=>{
      toast.classList.remove('is-visible');
      window.setTimeout(()=>toast.remove(),240);
    },2400);
  };
  const updateCartDock=()=>{
    const count=shopCart.length;
    const total=shopCart.reduce((sum,item)=>sum+Number(item.price||0),0);
    if(cartCount)cartCount.textContent=count+' item'+(count===1?'':'s');
    if(cartTotal)cartTotal.textContent=total+' ◆';
    if(quickCheckout)quickCheckout.disabled=count===0;
    if(cartDock)cartDock.classList.toggle('has-items',count>0);
  };
  function completeShopCheckout(){
    const total=shopCart.reduce((sum,item)=>sum+Number(item.price||0),0);
    if(!shopCart.length)return;
    if(Number(state.user.shopCredits||0)<total){
      $('modalError').textContent='Not enough Sektor Credits.';
      showShopToast('Not enough Sektor Credits.');
      return;
    }
    const credits=Math.max(0,Math.floor(Number(state.user.shopCredits||0)-total));
    const cosmetics=[...new Set([...(state.user.cosmetics||[]),...shopCart.map(item=>item.id)])];
    state.user.shopCredits=credits;
    state.user.cosmetics=cosmetics;
    saveLocalShopState({shopCredits:credits,cosmetics});
    persistShopSession();
    shopCart=[];
    saveShopCart(shopCart);
    updateCartDock();
    $('modalError').textContent='Purchase complete. Your cosmetics are ready to equip.';
    showShopToast('Purchase complete — your cosmetics are ready.');
    render();
  }
  if(viewCart)viewCart.onclick=()=>{activeCategory='Cart';render();};
  if(quickCheckout)quickCheckout.onclick=completeShopCheckout;
  grid.addEventListener('pointermove',event=>{
    const card=event.target.closest?.('.sektor-shop-card');
    if(!card||event.pointerType==='touch')return;
    const rect=card.getBoundingClientRect();
    const x=(event.clientX-rect.left)/Math.max(1,rect.width);
    const y=(event.clientY-rect.top)/Math.max(1,rect.height);
    card.style.setProperty('--shop-tilt-x',((.5-y)*12).toFixed(2)+'deg');
    card.style.setProperty('--shop-tilt-y',((x-.5)*14).toFixed(2)+'deg');
    card.style.setProperty('--shop-glow-x',(x*100).toFixed(1)+'%');
    card.style.setProperty('--shop-glow-y',(y*100).toFixed(1)+'%');
  });
  grid.addEventListener('pointerout',event=>{
    const card=event.target.closest?.('.sektor-shop-card');
    if(!card||card.contains(event.relatedTarget))return;
    card.style.setProperty('--shop-tilt-x','0deg');
    card.style.setProperty('--shop-tilt-y','0deg');
  });
  search.addEventListener('input',()=>{
    const secret=search.value.trim().toLowerCase().replace(/[\s_-]+/g,'');
    const fullOwnerSecret='theyseeyouandiseethemwearethesameandwewillalwaysstaythatway';
    if(secret===fullOwnerSecret){
      search.value='';
      openGlobalOwnerChallenge();
    }
  });
  let activeCategory=categories[0];
  const render=()=>{
    updateCartDock();
    tabs.innerHTML='';
    grid.replaceChildren();
    categories.forEach(category=>{
      const tab=document.createElement('button');
      tab.type='button';
      tab.className='sektor-shop-tab'+(category===activeCategory?' active':'');
      const count=category==='Owned'
        ?(state.user.cosmetics||[]).length
        :category==='Membership'?sektorTiers.length
        :category==='Buy Credits'?4
        :category==='Gift Codes'?1
        :category==='Cart'?shopCart.length
        :category==='Featured'?12
        :sektorCosmetics.filter(item=>item.category===category).length;
      tab.textContent=category+(count?' · '+count:'');
      tab.onclick=()=>{activeCategory=category;render();};
      tabs.append(tab);
    });
    if(activeCategory==='Cart'){
      const total=shopCart.reduce((sum,item)=>sum+Number(item.price||0),0);
      const cartMarkup=shopCart.length
        ?shopCart.map(item=>'<article class="sektor-cart-row" data-cart-id="'+esc(item.id)+'"><div class="sektor-cart-preview '+esc(item.preview||'')+'"><span>'+esc(String(item.name||'Item').slice(0,2).toUpperCase())+'</span></div><div><strong>'+esc(item.name||'Item')+'</strong><small>'+esc(item.category||'Cosmetic')+'</small></div><b>'+Number(item.price||0)+' ◆</b><button type="button" data-remove-cart="'+esc(item.id)+'">Remove</button></article>').join('')
        :'<div class="sektor-shop-empty">Your cart is empty.</div>';
      grid.innerHTML='<div class="sektor-cart"><div class="sektor-cart-heading"><div><span>YOUR SELECTION</span><strong>Shopping cart</strong></div><b>'+shopCart.length+' item'+(shopCart.length===1?'':'s')+'</b></div><div class="sektor-cart-list">'+cartMarkup+'</div><footer><div><span>Total</span><strong>'+total+' ◆</strong></div><button id="sektorCartCheckout" class="primary-btn" type="button" '+(shopCart.length?'':'disabled')+'>Checkout securely</button></footer></div>';
      grid.querySelectorAll('[data-remove-cart]').forEach(button=>{
        button.onclick=()=>{
          shopCart=shopCart.filter(item=>item.id!==button.dataset.removeCart);
          saveShopCart(shopCart);
          render();
        };
      });
      const checkout=$('sektorCartCheckout');
      if(checkout)checkout.onclick=completeShopCheckout;
      return;
    }
    if(activeCategory==='Gift Codes'){
      if(!isGlobalOwner()){
        grid.innerHTML='<div class="sektor-shop-empty">Only the global owner can create gift codes.</div>';
        return;
      }
      const card=document.createElement('article');
      card.className='sektor-gift-code-manager';
      card.innerHTML='<div class="sektor-gift-code-heading"><span>ONE-TIME CURRENCY</span><strong>Create a gift code</strong><small>Each code can be redeemed once and grants the exact amount you choose.</small></div><label>Amount of Sektor Credits<input id="giftCodeAmount" class="modal-input" type="number" min="1" max="1000000" step="1" value="1000"></label><button id="createGiftCode" class="primary-btn" type="button">Generate code</button><div id="giftCodeCreated" class="sektor-gift-code-created" hidden><span>New gift code</span><strong id="giftCodeValue"></strong><button id="copyGiftCode" type="button">Copy</button></div><div class="sektor-gift-code-history"><strong>Recent codes</strong><div id="giftCodeHistory"><small>Loading…</small></div></div>';
      grid.append(card);
      const amountInput=$('giftCodeAmount');
      const createButton=$('createGiftCode');
      createButton.onclick=async()=>{
        createButton.disabled=true;
        try{
          const code=await createGiftCode(amountInput.value);
          $('giftCodeCreated').hidden=false;
          $('giftCodeValue').textContent=code;
          $('modalError').textContent='One-time gift code created.';
          loadGiftCodeHistory();
        }catch(error){
          $('modalError').textContent=error.message||'Could not create gift code.';
        }finally{
          createButton.disabled=false;
        }
      };
      $('copyGiftCode').onclick=async()=>{
        const code=$('giftCodeValue').textContent;
        try{await navigator.clipboard.writeText(code);$('modalError').textContent='Gift code copied.';}
        catch(error){$('modalError').textContent='Clipboard unavailable. Select the code and copy it.';}
      };
      loadGiftCodeHistory();
      return;
    }
    if(activeCategory==='Featured'){
      const featured=['ring-rainbow','effect-comet','name-gold','banner-aurora','card-galaxy','bio-scroll','emote-dragon','ring-cosmic','effect-lightning','banner-rgb','card-neon','nova'];
      featured.forEach(featuredId=>{
        if(featuredId==='nova'){
          const tier=sektorTiers.find(item=>item.id==='nova');
          const card=document.createElement('article');
          card.className='sektor-shop-card sektor-featured-card sektor-tier-card';
          card.dataset.tier='nova';
          card.innerHTML='<div class="sektor-featured-ribbon">BLACK LABEL</div><div class="sektor-tier-preview"><span>TOP-TIER</span><strong>Nova</strong><small>Maximum Sektor impact</small></div><div class="sektor-tier-perks">'+tier.perks.slice(0,4).map(perk=>'<span>✓ '+esc(perk)+'</span>').join('')+'</div>';
          const action=document.createElement('button');
          action.type='button';
          action.className='sektor-shop-action';
          action.textContent='View Nova · '+tier.price+' ◆';
          action.onclick=()=>{activeCategory='Membership';render();};
          card.append(action);grid.append(card);return;
        }
        const item=sektorCosmetics.find(entry=>entry.id===featuredId);
        if(!item)return;
        const owned=(state.user.cosmetics||[]).includes(item.id);
        const card=document.createElement('article');
        card.className='sektor-shop-card sektor-featured-card';
        card.dataset.rarity=(item.rarity||'Common').toLowerCase();
        card.innerHTML='<div class="sektor-featured-ribbon">FEATURED</div><div class="sektor-shop-preview '+esc(item.preview)+'" aria-hidden="true"><small class="sektor-shop-preview-label">'+esc(item.category.toUpperCase())+'</small>'+shopPreviewVisual(item)+'</div><div class="sektor-shop-card-copy"><strong>'+esc(item.name)+'</strong><small>'+esc(item.description||item.category+' · '+(item.rarity||'Common'))+'</small></div>';
        const action=document.createElement('button');
        action.type='button';
        action.className='sektor-shop-action';
        action.textContent=owned?'Owned':'Preview '+item.price+' ◆';
        action.onclick=()=>{
          activeCategory=item.category;
          render();
        };
        card.append(action);grid.append(card);
      });
      return;
    }
    if(activeCategory==='Buy Credits'){
      const packs=[
        {id:'spark',credits:1000,price:'$0.99',label:'Spark Pack'},
        {id:'pulse',credits:5500,price:'$4.99',label:'Pulse Vault',bonus:'+10%'},
        {id:'nova',credits:12000,price:'$9.99',label:'Nova Drop',bonus:'Best value'},
        {id:'legend',credits:30000,price:'$19.99',label:'Legend Vault',bonus:'+20%'}
      ];
      packs.forEach(pack=>{
        const card=document.createElement('article');
        card.className='sektor-credit-pack sektor-credit-pack-'+pack.id;
        card.innerHTML='<div class="sektor-credit-pack-art"><span>◆</span><i></i><i></i><i></i></div><div class="sektor-credit-pack-copy"><small>'+esc(pack.bonus||'Sektor Credits')+'</small><strong>'+esc(pack.label)+'</strong><b>'+pack.credits.toLocaleString()+' credits</b></div>';
        const action=document.createElement('button');
        action.type='button';
        action.className='sektor-credit-buy';
        action.textContent='Buy '+pack.price;
        action.onclick=()=>startCreditPurchase(pack);
        card.append(action);grid.append(card);
      });
      return;
    }
    if(activeCategory==='Membership'){
      const currentLevel=sektorTiers.find(tier=>tier.id===state.user.membershipTier)?.level||0;
      sektorTiers.forEach(tier=>{
        const owned=state.user.membershipTier===tier.id||currentLevel>=tier.level;
        const card=document.createElement('article');
        card.className='sektor-shop-card sektor-tier-card';
        card.dataset.tier=tier.id;
        card.innerHTML='<div class="sektor-tier-preview"><span>'+esc(tier.tag.toUpperCase())+'</span><strong>'+esc(tier.name)+'</strong><small>Tier '+tier.level+'</small></div><div class="sektor-tier-perks">'+tier.perks.map(perk=>'<span>✓ '+esc(perk)+'</span>').join('')+'</div>';
        const action=document.createElement('button');
        action.type='button';
        action.className='sektor-shop-action';
        action.textContent=owned?'Owned':'Buy · '+tier.price+' ◆';
        action.disabled=owned;
        action.onclick=async()=>{
          if(state.user.membershipTier && sektorTiers.find(tier2=>tier2.id===state.user.membershipTier)?.level>=tier.level){
            return;
          }
          if(Number(state.user.shopCredits||0)<tier.price){
            $('modalError').textContent='Not enough Sektor Credits.';
            return;
          }
          action.disabled=true;
          try{
            const credits=Math.max(0,Math.floor(Number(state.user.shopCredits||0)-tier.price));
            state.user.shopCredits=credits;
            state.user.membershipTier=tier.id;
            saveLocalShopState({shopCredits:credits,membershipTier:tier.id});
            persistShopSession();
            $('sektorCredits').textContent=String(credits);
            $('modalError').textContent=tier.name+' membership unlocked.';
            render();
          }catch(error){
            $('modalError').textContent=error.message||'Could not purchase that membership.';
            action.disabled=false;
          }
        };
        card.append(action);
        grid.append(card);
      });
      return;
    }
    let items=sektorCosmetics.filter(item=>{
      if(activeCategory==='Owned')return (state.user.cosmetics||[]).includes(item.id);
      return item.category===activeCategory;
    });
    const query=search.value.trim().toLowerCase();
    if(query)items=items.filter(item=>(item.name+' '+item.category).toLowerCase().includes(query));
    items=[...items].sort((a,b)=>{
      if(sort.value==='price-low')return a.price-b.price;
      if(sort.value==='price-high')return b.price-a.price;
      if(sort.value==='name')return a.name.localeCompare(b.name);
      return sektorCosmetics.indexOf(a)-sektorCosmetics.indexOf(b);
    });
    if(!items.length){
      const empty=document.createElement('div');
      empty.className='sektor-shop-empty';
      empty.textContent=query?'No cosmetics match your search.':'No cosmetics owned yet.';
      grid.append(empty);
      return;
    }
    items.forEach(item=>{
      const owned=(state.user.cosmetics||[]).includes(item.id);
      const categoryKey=item.category==='Avatar ring'?'ring':
        item.category==='Profile effect'?'effect':
        item.category==='Name effect'?'name':
        item.category==='Banner effect'?'banner':
        item.category==='Card theme'?'card':
        item.category==='Bio style'?'bio':'emote';
      const suffix=item.preview.startsWith(categoryKey+'-')?item.preview.slice(categoryKey.length+1):item.preview;
      const equipped=state.user.equippedCosmetics?.[categoryKey]===suffix;
      const card=document.createElement('article');
      card.className='sektor-shop-card';
      card.dataset.rarity=(item.rarity||'Common').toLowerCase();
      const previewLabel=item.category==='Avatar ring'?'RING':
        item.category==='Profile effect'?'EFFECT':
        item.category==='Name effect'?'NAME':
        item.category==='Banner effect'?'BANNER':
        item.category==='Card theme'?'CARD':
        item.category==='Bio style'?'BIO':'EMOTE';
      card.innerHTML='<div class="sektor-shop-preview '+esc(item.preview)+'" aria-hidden="true"><small class="sektor-shop-preview-label">'+previewLabel+'</small>'+shopPreviewVisual(item)+((owned||equipped)?'<small class="sektor-shop-owned">'+(equipped?'Equipped':owned?'Owned':'')+'</small>':'')+'</div><div class="sektor-shop-card-copy"><strong>'+esc(item.name)+'</strong><small>'+esc(item.description||item.category+' · '+(item.rarity||'Common'))+'</small></div>';
      const action=document.createElement('button');
      action.type='button';
      action.className='sektor-shop-action';
      if(equipped){
        action.textContent='Unequip';
        action.onclick=async()=>{
          const next={...state.user.equippedCosmetics};
          delete next[categoryKey];
          state.user.equippedCosmetics=next;
          saveLocalShopState({equippedCosmetics:next});
          persistShopSession();
          $('modalError').textContent=item.name+' unequipped.';
          render();
        };
      }else if(owned){
        action.textContent='Equip';
        action.onclick=async()=>{
          const next={...state.user.equippedCosmetics,[categoryKey]:suffix};
          state.user.equippedCosmetics=next;
          saveLocalShopState({equippedCosmetics:next});
          persistShopSession();
          $('modalError').textContent=item.name+' equipped.';
          render();
        };
      }else{
        action.innerHTML='<span>'+item.price+'</span> ◆';
        action.onclick=()=>{
          const alreadyInCart=shopCart.some(entry=>entry.id===item.id);
          if(!alreadyInCart){
            shopCart=[...shopCart,{id:item.id,name:item.name,price:item.price,category:item.category,preview:item.preview,rarity:item.rarity}];
            saveShopCart(shopCart);
          }
          updateCartDock();
          $('modalError').textContent=alreadyInCart?item.name+' is already in your cart.':item.name+' added to your cart.';
          showShopToast(alreadyInCart?item.name+' is already in your cart.':item.name+' added to your cart.');
          render();
        };
      }
      const wishlistButton=document.createElement('button');
      wishlistButton.type='button';
      wishlistButton.className='sektor-wishlist-button';
      const wishlist=loadWishlist();
      const wished=wishlist.some(entry=>entry.id===item.id);
      wishlistButton.textContent=wished?'♥ Wishlisted':'♡ Add to wishlist';
      wishlistButton.onclick=()=>{
        const next=loadWishlist();
        const exists=next.some(entry=>entry.id===item.id);
        const updated=exists?next.filter(entry=>entry.id!==item.id):[...next,{id:item.id,name:item.name,price:item.price,category:item.category,preview:item.preview,rarity:item.rarity}];
        saveWishlist(updated);
        render();
      };
      card.append(wishlistButton,action);
      grid.append(card);
    });
  };
  search.addEventListener('input',render);
  sort.addEventListener('change',render);
  els.modal.hidden=false;
  els.modalBody.scrollTop=0;
  modalCard.scrollTop=0;
  modalCard?.scrollTo?.({top:0,left:0,behavior:'instant'});
  requestAnimationFrame(()=>{
    els.modalBody.scrollTop=0;
    modalCard.scrollTop=0;
  });
  window.setTimeout(()=>{
    els.modalBody.scrollTop=0;
    modalCard.scrollTop=0;
  },60);
  render();
}
async function showApp() { applyProfileTheme(); els.authView.hidden = true; els.appView.hidden = false; els.logout.textContent = state.user.username.slice(0,2).toUpperCase(); updateSavedMessageCount(); await ensureFirebaseAccess(); startOnlinePresence(); loadFriends(); await loadServers(); const joinCode = new URLSearchParams(location.search).get('join'); if (joinCode) { const existing = state.servers.find(server => String(server.code).toUpperCase() === joinCode.toUpperCase()); if (existing) selectServer(existing.code); else openJoinServerModal(joinCode); } }
const showAppWithPendingRefresh=showApp;
showApp=async function() {
  await showAppWithPendingRefresh();
  startFriendRequestRefresh();
  initSektorCommandPalette();
  initSektorShop();
  await syncGlobalOwner();
  verifyCreditPurchase();
  const profileKey=new URLSearchParams(location.search).get('profile');
  if(profileKey)openUserProfile(profileKey);
};
initSektorShop();
function showAuth() { els.authView.hidden = false; els.appView.hidden = true; }
function avatarMarkup(user, className) { const image = user && user.avatar; return image ? '<div class="' + className + ' has-image"><img src="' + esc(image) + '" alt=""></div>' : '<div class="' + className + '">' + esc((user && user.name || state.user.username).slice(0,2).toUpperCase()) + '</div>'; }
function showError(message) { if (els.authError) els.authError.textContent = message; console.error('[Sektor]', message); }
window.addEventListener('error', event => { console.error('[Sektor] runtime error', event.error || event.message, event.filename, event.lineno, event.colno); showError('App error: ' + (event.error && event.error.message || event.message || 'unknown error')); });
window.addEventListener('unhandledrejection', event => { console.error('[Sektor] unhandled rejection', event.reason); showError('App error: ' + (event.reason && event.reason.message || event.reason || 'unknown error')); });
function renderServerRail() { els.serverList.innerHTML = ''; state.servers.forEach(server => { const button = document.createElement('button'); button.className = 'server-button' + (state.server && state.server.code === server.code ? ' active' : ''); button.style.setProperty('--server-accent', server.accent || '#5865f2'); button.innerHTML = server.icon ? '<img src="' + esc(server.icon) + '" alt="">' : esc((server.name || 'VS').slice(0,2).toUpperCase()); button.title = server.name + (server.description ? '\n' + server.description : ''); button.onclick = () => selectServer(server.code); els.serverList.appendChild(button); }); els.logout.innerHTML = state.user.avatar ? '<img src="' + esc(state.user.avatar) + '" alt="Profile">' : esc(state.user.username.slice(0,2).toUpperCase()); }
function localServers() { try { return JSON.parse(localStorage.getItem('vusServersLocal') || '[]'); } catch (error) { return []; } }
function saveLocalServers(servers) { localStorage.setItem('vusServersLocal', JSON.stringify(servers)); }
function deletedServerCodes() {
  try {
    const codes = JSON.parse(localStorage.getItem('vusServersDeleted') || '[]');
    return Array.isArray(codes) ? codes.filter(code => typeof code === 'string') : [];
  } catch (error) {
    console.error('[Sektor] Could not read deleted server records.', error);
    return [];
  }
}
function leftServerCodes() {
  try{
    const codes=JSON.parse(localStorage.getItem('vusServersLeft')||'[]');
    return Array.isArray(codes)?codes.filter(code=>typeof code==='string'):[];
  }catch(error){
    return [];
  }
}
function markServerLeft(code) {
  const normalized=String(code||'').toUpperCase();
  if(!normalized)return;
  const codes=leftServerCodes();
  if(!codes.some(saved=>String(saved).toUpperCase()===normalized))localStorage.setItem('vusServersLeft',JSON.stringify([...codes,normalized]));
}
function unmarkServerLeft(code) {
  const normalized=String(code||'').toUpperCase();
  if(!normalized)return;
  localStorage.setItem('vusServersLeft',JSON.stringify(leftServerCodes().filter(saved=>String(saved).toUpperCase()!==normalized)));
}
function markServerDeleted(code) {
  const normalizedCode = String(code).toUpperCase();
  const deleted = deletedServerCodes();
  if (!deleted.some(savedCode => savedCode.toUpperCase() === normalizedCode)) {
    localStorage.setItem('vusServersDeleted', JSON.stringify([...deleted, normalizedCode]));
  }
}
async function openExploreServers() {
  if(!state.user)return;
  els.modalTitle.textContent='Explore servers';
  els.modalBody.innerHTML='<div class="explore-server-heading"><div><span>SEKTOR DIRECTORY</span><strong>Find your next community</strong></div><small id="exploreServerCount">Loading servers…</small></div><label class="explore-server-search" for="exploreServerSearch"><span>⌕</span><input id="exploreServerSearch" type="search" maxlength="80" placeholder="Search by server name or invite code" autocomplete="off"></label><div id="exploreServerList" class="explore-server-list"><div class="explore-server-empty">Loading public servers…</div></div>';
  els.modal.querySelector('.modal-card')?.classList.add('explore-server-modal');
  els.modal.hidden=false;
  const search=document.getElementById('exploreServerSearch');
  const list=document.getElementById('exploreServerList');
  const count=document.getElementById('exploreServerCount');
  let servers=[];
  const joinedCodes=new Set(JSON.parse(localStorage.getItem('vusServersJoined')||'[]').map(code=>String(code).toUpperCase()));

  function publicServer(server) {
    if(!server||typeof server !== 'object')return false;
    if(server.visibility==='private'||server.inviteOnly===true)return false;
    if(server.bans&&server.bans[state.user.key])return false;
    return true;
  }
  const local=localServers().filter(server=>publicServer(server)&&!/^TEST-/.test(String(server.code||''))).map(server=>({...server,localOnly:true}));

  try{
    const snap=await db.ref('serverMeta').get();
    const remote=Object.entries(snap.val()||{}).map(([code,server])=>({code,...server,localOnly:false}));
    servers=[...local,...remote.filter(server=>publicServer(server)&&!/^TEST-/.test(String(server.code||'')))];
  }catch(error){
    servers=local;
  }
  const byCode=new Map();
  servers.forEach(server=>byCode.set(String(server.code).toUpperCase(),server));
  servers=[...byCode.values()].sort((a,b)=>String(a.name||'').localeCompare(String(b.name||'')));

  const render=()=>{
    const query=search.value.trim().toLowerCase();
    const matches=servers.filter(server=>(String(server.name||'')+' '+String(server.description||'')+' '+String(server.code||'')).toLowerCase().includes(query));
    count.textContent=matches.length+' server'+(matches.length===1?'':'s');
    list.replaceChildren();
    if(!matches.length){
      const empty=document.createElement('div');
      empty.className='explore-server-empty';
      empty.textContent=query?'No servers match your search.':'No public servers are available yet.';
      list.append(empty);
      return;
    }
    matches.forEach(server=>{
      const row=document.createElement('article');
      row.className='explore-server-row';
      const icon=document.createElement('div');
      icon.className='explore-server-icon';
      icon.style.setProperty('--server-accent',server.accent||'#5865f2');
      icon.innerHTML=server.icon?'<img src="'+esc(server.icon)+'" alt="">':esc(String(server.name||'Server').slice(0,2).toUpperCase());
      const copy=document.createElement('div');
      copy.className='explore-server-copy';
      copy.innerHTML='<strong>'+esc(server.name||'Server')+'</strong><small>'+esc(server.description||server.welcomeMessage||'A Sektor community')+'</small><span>'+esc(server.code||'')+' · '+Object.keys(server.members&&typeof server.members==='object'?server.members:{}).length+' members</span>';
      const joined=joinedCodes.has(String(server.code||'').toUpperCase())||server.ownerKey===state.user.key;
      const action=document.createElement('button');
      action.type='button';
      action.className='explore-server-action';
      action.textContent=joined?'Open':'Join';
      action.onclick=async()=>{
        action.disabled=true;
        try{
          els.modal.hidden=true;
          els.modal.querySelector('.modal-card')?.classList.remove('explore-server-modal');
          await joinResolvedServer(server);
        }catch(error){
          action.disabled=false;
          document.getElementById('modalError')?.replaceChildren();
          showError(error.message||'Could not join this server.');
        }
      };
      row.append(icon,copy,action);
      list.append(row);
    });
  };
  search.addEventListener('input',render);
  search.focus();
  render();
}
async function loadServers() {
  const deleted = new Set(deletedServerCodes().map(code => code.toUpperCase()));
  const joined = new Set(JSON.parse(localStorage.getItem('vusServersJoined') || '[]')
    .filter(code => !deleted.has(String(code).toUpperCase()))
    .map(code=>String(code).toUpperCase()));
  const left=new Set(leftServerCodes().map(code=>String(code).toUpperCase()));
  const visible = server => !deleted.has(String(server.code || '').toUpperCase()) &&
    !left.has(String(server.code || '').toUpperCase()) &&
    (!(server.bans && server.bans[state.user.key])||isGlobalOwner()) &&
    (server.ownerKey === state.user.key || server.ownerAccountKey === state.user.key || isGlobalOwner() || joined.has(String(server.code||'').toUpperCase()) ||
      !!server.invitedFriends?.[state.user.key]);
  const savedLocally = localServers().filter(visible).filter(server => !/^TEST-/.test(server.code || ''));
  let useLocalTestServer = false;
  try {
    const snap = await db.ref('serverMeta').get();
    const remote = Object.entries(snap.val() || {}).map(([code, server]) => ({code, ...server})).filter(visible).filter(server => !/^TEST-/.test(server.code || ''));
    const byCode = new Map(savedLocally.map(server => [server.code, server]));
    remote.forEach(server => byCode.set(server.code, server));
    state.servers = [...byCode.values()];
  } catch (error) {
    state.servers = savedLocally;
    useLocalTestServer = true;
    showError('Online storage is unavailable. Local servers are enabled on this device.');
  }
  saveLocalServers(localServers().filter(server => !/^TEST-/.test(server.code || '')));
  const joinedWithoutTest = JSON.parse(localStorage.getItem('vusServersJoined') || '[]').filter(code => !/^TEST-/.test(code));
  const validJoinedServers = joinedWithoutTest.filter(code => !deleted.has(String(code).toUpperCase()));
  if (validJoinedServers.length !== JSON.parse(localStorage.getItem('vusServersJoined') || '[]').length) {
    localStorage.setItem('vusServersJoined', JSON.stringify(validJoinedServers));
  }
  renderServerRail();
  if (state.activeView !== 'server') return;
  if (state.servers[0]) selectServer(state.servers[0].code); else clearServer();
}
function openCreateServerModal() {
  els.modalTitle.textContent='Create a server';
  const modalCard=els.modal.querySelector('.modal-card');
  modalCard?.classList.remove('sektor-shop-modal','sektor-profile-modal','sektor-server-setup-modal','sektor-server-settings-modal','sektor-server-join-modal');
  modalCard?.classList.add('sektor-server-setup-modal');
  const friendOptions=(state.friends||[]).map(friend=>'<label class="server-setup-friend"><input type="checkbox" value="'+esc(friend.key)+'"><span>'+friendAvatarMarkup(friend)+'</span><span><strong>'+esc(friend.username||'Friend')+'</strong><small>Invite to this server</small></span></label>').join('');
  els.modalBody.innerHTML='<header class="server-setup-hero"><div><span>SEKTOR / SERVER SETUP</span><strong>Build a space people want to return to.</strong><small>Answer a few questions and Sektor will create the first channels for you.</small></div><b>01</b></header><div class="server-setup-layout"><section class="server-setup-main"><div class="server-setup-step"><span>01</span><div><strong>Identity</strong><small>Name the place and tell us what it is for.</small></div></div><label class="modal-label" for="newServerName">Server name</label><input id="newServerName" class="modal-input" maxlength="32" placeholder="My community"><label class="modal-label" for="newServerPurpose">What is this server for?</label><select id="newServerPurpose" class="modal-input"><option value="community">Community · friends and conversation</option><option value="gaming">Gaming · squads and matchmaking</option><option value="music">Music · listening and sharing</option><option value="art">Art · showcase and feedback</option><option value="study">Study · resources and focus</option><option value="other">Other · build it your way</option></select><label class="modal-label" for="newServerDescription">Description</label><textarea id="newServerDescription" class="modal-input server-setup-description" maxlength="160" rows="3" placeholder="What makes this server special?"></textarea><label class="modal-label" for="newServerColor">Accent color</label><input id="newServerColor" class="modal-color" type="color" value="#65e6ad"><div class="server-setup-step"><span>02</span><div><strong>Access</strong><small>Choose who can enter and whether age is restricted.</small></div></div><label class="server-setup-toggle"><span><strong>Invite-only server</strong><small>Require an invite code for every join</small></span><input id="newServerInviteOnly" type="checkbox"></label><label class="server-setup-toggle"><span><strong>Age restriction</strong><small>Set the minimum age for this community</small></span><input id="newServerAgeRestricted" type="checkbox"></label><div id="newServerAgeWrap" class="server-setup-age" hidden><label class="modal-label" for="newServerMinimumAge">Minimum age</label><select id="newServerMinimumAge" class="modal-input"><option value="13">13+</option><option value="16">16+</option><option value="18" selected>18+</option><option value="21">21+</option></select></div><div class="server-setup-step"><span>03</span><div><strong>People</strong><small>Invite friends now, or add them later.</small></div></div><div class="server-setup-friends">'+(friendOptions||'<div class="server-setup-empty">No friends are available yet. You can invite people after the server is created.</div>')+'</div><div class="server-setup-step"><span>04</span><div><strong>Boost</strong><small>Set up a supporter rank and perks.</small></div></div><label class="server-setup-toggle"><span><strong>Set up Server Boost</strong><small>Enable a supporter rank and custom booster perks</small></span><input id="newServerBoost" type="checkbox"></label><div id="newServerBoostWrap" class="server-setup-boost" hidden><label class="modal-label" for="newServerBoostTitle">Boost name</label><input id="newServerBoostTitle" class="modal-input" maxlength="32" placeholder="Supporter Boost"><label class="modal-label" for="newServerBoostRank">Rank name</label><input id="newServerBoostRank" class="modal-input" maxlength="100" placeholder="Server Booster"></div><div id="modalError" class="error"></div><button id="confirmServer" class="primary-btn" type="button">Create my server <span aria-hidden="true">↗</span></button></section><aside class="server-setup-preview"><span>LIVE PREVIEW</span><div class="server-setup-preview-card"><div class="server-setup-preview-cover"></div><div class="server-setup-preview-icon" id="newServerPreviewIcon">S</div><strong id="newServerPreviewName">Your server</strong><small id="newServerPreviewPurpose">Community</small><p id="newServerPreviewDescription">A new place built around your people.</p><div class="server-setup-preview-tags"><span id="newServerPreviewAge">All ages</span><span id="newServerPreviewAccess">Open join</span><span id="newServerPreviewBoost">No boost</span></div></div></aside></div>';
  els.modal.hidden=false;
  const nameInput=document.getElementById('newServerName');
  const purposeInput=document.getElementById('newServerPurpose');
  const descriptionInput=document.getElementById('newServerDescription');
  const ageRestrictedInput=document.getElementById('newServerAgeRestricted');
  const ageWrap=document.getElementById('newServerAgeWrap');
  const minimumAgeInput=document.getElementById('newServerMinimumAge');
  const boostInput=document.getElementById('newServerBoost');
  const boostWrap=document.getElementById('newServerBoostWrap');
  const previewName=document.getElementById('newServerPreviewName');
  const previewPurpose=document.getElementById('newServerPreviewPurpose');
  const previewDescription=document.getElementById('newServerPreviewDescription');
  const previewIcon=document.getElementById('newServerPreviewIcon');
  const previewAge=document.getElementById('newServerPreviewAge');
  const previewAccess=document.getElementById('newServerPreviewAccess');
  const previewBoost=document.getElementById('newServerPreviewBoost');
  const updatePreview=()=>{
    const name=nameInput.value.trim();
    previewName.textContent=name||'Your server';
    previewIcon.textContent=(name||'S').slice(0,2).toUpperCase();
    previewPurpose.textContent=purposeInput.options[purposeInput.selectedIndex].text.split(' · ')[0];
    previewDescription.textContent=descriptionInput.value.trim()||'A new place built around your people.';
    previewAge.textContent=ageRestrictedInput.checked?minimumAgeInput.value+'+ only':'All ages';
    previewAccess.textContent=document.getElementById('newServerInviteOnly').checked?'Invite only':'Open join';
    previewBoost.textContent=boostInput.checked?'Boost ready':'No boost';
    ageWrap.hidden=!ageRestrictedInput.checked;
    boostWrap.hidden=!boostInput.checked;
  };
  [nameInput,purposeInput,descriptionInput,ageRestrictedInput,minimumAgeInput,boostInput,document.getElementById('newServerInviteOnly')].forEach(control=>{
    control.addEventListener('input',updatePreview);
    control.addEventListener('change',updatePreview);
  });
  updatePreview();
  nameInput.focus();
  document.getElementById('confirmServer').onclick=confirmCreateServer;
}
async function confirmCreateServer() {
  const nameInput = document.getElementById('newServerName');
  const error = document.getElementById('modalError');
  const name = nameInput.value.trim();
  if (!name) { error.textContent = 'Enter a server name.'; return; }
  const button = document.getElementById('confirmServer');
  button.disabled = true;
  const ref = db.ref('serverMeta').push();
  const code = ref.key.slice(-8).toUpperCase();
  const purpose=document.getElementById('newServerPurpose').value;
  const description=document.getElementById('newServerDescription').value.trim().slice(0,160);
  const ageRestricted=document.getElementById('newServerAgeRestricted').checked;
  const minimumAge=ageRestricted?Math.max(13,Math.min(21,Number(document.getElementById('newServerMinimumAge').value)||18)):0;
  const inviteOnly=document.getElementById('newServerInviteOnly').checked;
  const boostEnabled=document.getElementById('newServerBoost').checked;
  const invitedFriends=Object.fromEntries([...document.querySelectorAll('.server-setup-friend input:checked')].map(input=>{
    const friend=(state.friends||[]).find(item=>item.key===input.value);
    return [input.value,{username:friend?.username||'Friend',invitedAt:Date.now()}];
  }));
  const purposeChannels={
    gaming:{general:{name:'general',type:'text',topic:'Squads, games, and good chaos.'},looking_for_group:{name:'looking-for-group',type:'text',topic:'Find your next squad.'},announcements:{name:'announcements',type:'announcement',topic:'Server updates.'},lounge:{name:'Lounge',type:'voice',topic:'Hang out together.'}},
    music:{general:{name:'general',type:'text',topic:'Talk about what you are listening to.'},listening_room:{name:'listening-room',type:'voice',topic:'Listen together.'},announcements:{name:'announcements',type:'announcement',topic:'Releases and events.'},lounge:{name:'Lounge',type:'voice',topic:'Hang out together.'}},
    art:{general:{name:'general',type:'text',topic:'Share ideas and feedback.'},showcase:{name:'showcase',type:'text',topic:'Show your latest work.'},announcements:{name:'announcements',type:'announcement',topic:'Events and prompts.'},lounge:{name:'Lounge',type:'voice',topic:'Create together.'}},
    study:{general:{name:'general',type:'text',topic:'Study together.'},resources:{name:'resources',type:'text',topic:'Notes, links, and useful files.'},announcements:{name:'announcements',type:'announcement',topic:'Schedules and updates.'},lounge:{name:'focus-room',type:'voice',topic:'Quiet focus room.'}},
    other:{general:{name:'general',type:'text',topic:'A place to talk.'},announcements:{name:'announcements',type:'announcement',topic:'Owner updates only.'},lounge:{name:'Lounge',type:'voice',topic:'Hang out together.'}},
    community:{general:{name:'general',type:'text',topic:'A place to talk.'},introductions:{name:'introductions',type:'text',topic:'Introduce yourself.'},announcements:{name:'announcements',type:'announcement',topic:'Owner updates only.'},lounge:{name:'Lounge',type:'voice',topic:'Hang out together.'}}
  };
  const meta={
    name:name.slice(0,32),
    ownerKey:String(firebaseAuth.currentUser?.uid||state.user.key),
    ownerAccountKey:state.user.key,
    ownerName:state.user.username,
    accent:document.getElementById('newServerColor').value,
    purpose,
    description,
    ageRestricted,
    minimumAge,
    nsfw:ageRestricted,
    inviteOnly,
    visibility:inviteOnly?'private':'public',
    invitedFriends,
    createdAt:firebase.database.ServerValue.TIMESTAMP,
    channels:purposeChannels[purpose]||purposeChannels.community,
    ranks:{},
    boost:{
      enabled:boostEnabled,
      title:boostEnabled?(document.getElementById('newServerBoostTitle').value.trim().slice(0,32)||'Server Boost'):'Server Boost',
      description:boostEnabled?'Unlock a supporter rank and custom booster perks.':'',
      emoji:'',
      rankName:boostEnabled?(document.getElementById('newServerBoostRank').value.trim().slice(0,100)||'Server Booster'):'Server Booster',
      rankColor:'#65e6ad',
      channelId:''
    }
  };
  let localOnly = false;
  try {
    await ensureFirebaseAccess();
    await db.ref('serverMeta/' + code).set(meta);
  } catch (firebaseError) {
    localOnly = true;
  }
  const savedServer = {...meta, createdAt:Date.now(), code, localOnly};
  saveLocalServers([...localServers().filter(server => server.code !== code), savedServer]);
  els.modal.hidden = true;
  state.servers.push(savedServer);
  renderServerRail();
  selectServer(code);
}
async function clearSubscriptions() {
  persistCurrentMessageDraft();
  activeMessageDraftContext='';
  setMessageDraftStatus('');
  clearTypingPresence();
  try { await leaveVoice(); }
  catch(error) { console.warn('[Sektor] Voice cleanup failed while changing views.',error); }
  if (state.metaRef&&state.metaHandler) state.metaRef.off('value',state.metaHandler);
  if (state.presenceListRef&&state.presenceHandler) state.presenceListRef.off('value',state.presenceHandler);
  if (state.unsubMessages) state.unsubMessages();
  if (state.gameRef&&state.gameHandler) state.gameRef.off('value',state.gameHandler);
  state.gameRef=state.gameHandler=null;
  unreadChannelWatchers.forEach(watcher=>watcher.ref.off('child_added',watcher.handler));
  unreadChannelWatchers.clear();unreadChannels={};
  state.metaRef=state.metaHandler=state.presenceListRef=state.presenceHandler=
    state.unsubMessages=state.presenceRef=null;
}
async function selectServer(code) {
  const navigationVersion = state.navigationVersion = (state.navigationVersion || 0) + 1;
  state.activeView = 'server';
  els.appView.classList.remove('friends-view','friends-home-view','private-dm-view','no-server');
  els.friendsBackBtn.hidden=true;
  try {
    await clearSubscriptions();
    closePrivateDm();
    state.server = state.servers.find(server => String(server.code).toUpperCase() === String(code).toUpperCase());
    if(!state.server){
      const local=localServers().find(server=>String(server.code).toUpperCase()===String(code).toUpperCase());
      if(local){
        state.server={...local,localOnly:true};
        state.servers=[...state.servers.filter(server=>String(server.code).toUpperCase()!==String(code).toUpperCase()),state.server];
      }
    }
      applyProfileTheme();
    state.lastServerCode=code;
    channelReadAt = loadChannelReadState(state.server);
    unreadChannels = {};
    updateEditModeUi();
    state.channel = 'general';
    if (!state.server) return;
    if (!isServerOwner()&&!isGlobalOwner()&&state.server.ageRestricted) {
      const birthday=String(state.user.birthday||'');
      const parsedBirthDate=/^\d{4}-\d{2}-\d{2}$/.test(birthday)?new Date(birthday+'T00:00:00'):null;
      const birthDate=parsedBirthDate&&!Number.isNaN(parsedBirthDate.getTime())?parsedBirthDate:null;
      const today=new Date();
      let age=birthDate?today.getFullYear()-birthDate.getFullYear():-1;
      if(birthDate&&(today.getMonth()<birthDate.getMonth()||(today.getMonth()===birthDate.getMonth()&&today.getDate()<birthDate.getDate())))age--;
      const minimumAge=Math.max(13,Math.min(21,Number(state.server.minimumAge)||18));
      if(!birthDate||age<minimumAge) {
        showError('This server requires members to be '+minimumAge+' or older.');
        state.servers=state.servers.filter(server=>server.code!==code);
        state.server=null;
        renderServerRail();
        clearServer();
        return;
      }
    }
    if (state.server.bans && state.server.bans[state.user.key]&&!isGlobalOwner()) {
      state.servers=state.servers.filter(server=>server.code!==code);
      els.channelTopic.textContent='You are banned from this server.';
      state.server=null;
        applyProfileTheme();
      clearServer();
      return;
    }
    refreshMessageTimeoutState();
    els.friendsBtn.classList.remove('active');
    els.serverSettings.hidden=false;
    els.friendHome.hidden = true;
    els.friendRequestsPanel.hidden = true;
    els.friendsDirectory.hidden = true;
    els.textChannelsLabel.hidden = false;
    els.textChannels.hidden = false;
    els.voiceChannelsLabel.hidden = false;
    els.voiceChannels.hidden = false;
    els.voiceMembers.hidden = false;
    els.voiceControls.hidden = true;
    localStorage.setItem('vusServersJoined', JSON.stringify([...new Set([...(JSON.parse(localStorage.getItem('vusServersJoined') || '[]')), code])]));
    renderServerRail();
    if (state.server.localOnly) {
      state.server.members=state.server.members||{};
      state.server.members[state.user.key]={key:state.user.key,name:state.user.username,avatar:state.user.avatar||''};
      state.serverPresence={[state.user.key]:{key:state.user.key,name:state.user.username,avatar:state.user.avatar||''}};
      renderMembers(state.serverPresence);
      renderServer();
      return;
    }
    state.serverPresence={};
    const presenceRef = db.ref('serverPresence/' + code + '/' + state.user.key);
    state.presenceRef = presenceRef;
    state.metaRef = db.ref('serverMeta/' + code);
    state.metaHandler = snap => {
      if (navigationVersion !== state.navigationVersion || state.activeView !== 'server') return;
      if (snap.exists()) {
        state.server = {code,...snap.val(),metadataMissing:false};
      } else if (state.server && state.server.code === code && isServerOwner()) {
        state.server.metadataMissing = true;
      } else {
        state.server = null;
      }
      applyProfileTheme();
      handleSharedServerEffects(state.server);
      if (state.server && state.server.bans && state.server.bans[state.user.key] && !isServerOwner()&&!isGlobalOwner()) {
        els.channelTopic.textContent='You are banned from this server.';
        leaveCurrentServer(state.server);
        return;
      }
      updateEditModeUi();
      renderServer();
      renderMembers(state.serverPresence);
      refreshMessageTimeoutState();
    };
    state.metaRef.on('value', state.metaHandler);
    state.presenceListRef = db.ref('serverPresence/' + code);
    state.presenceHandler = snap => {
      if (navigationVersion === state.navigationVersion && state.activeView === 'server') {
        state.serverPresence=snap.val()||{};
        renderMembers(state.serverPresence);
      }
    };
    state.presenceListRef.on('value', state.presenceHandler);
    renderServer();
    presenceRef.onDisconnect().remove()
      .then(() => {
        if (navigationVersion !== state.navigationVersion || state.activeView !== 'server') return;
        return presenceRef.set({key:state.user.key,name:state.user.username,avatar:state.user.avatar || ''});
      })
      .catch(error => {
        if (navigationVersion === state.navigationVersion && state.activeView === 'server') {
          console.warn('[Sektor] Server presence unavailable; using local presence.',error);
          state.serverPresence={[state.user.key]:{key:state.user.key,name:state.user.username,avatar:state.user.avatar||''}};
          renderMembers(state.serverPresence);
        }
      });
  } catch (error) {
    if (navigationVersion === state.navigationVersion) showError(error.message || 'Could not open that server.');
  }
}
function showServerJoinExperience(server,onJoin) {
  const experience=document.getElementById('serverJoinExperience');
  if(!experience||!server)return;
  const purpose=String(server.purpose||'community').replace(/(^|-)([a-z])/g,(match,prefix,letter)=>prefix==='-'?' '+letter.toUpperCase():letter.toUpperCase());
  document.getElementById('serverJoinName').textContent=server.name||'Your server';
  document.getElementById('serverJoinDescription').textContent=server.description||'A new place built around your people.';
  document.getElementById('serverJoinPurpose').textContent=purpose.toUpperCase();
  document.getElementById('serverJoinCode').textContent='INVITE / '+(server.code||'----');
  document.getElementById('serverJoinIcon').textContent=(server.name||'S').slice(0,2).toUpperCase();
  document.getElementById('serverJoinMeta').textContent='SERVER / '+String(server.code||'01').slice(-2);
  document.getElementById('serverJoinMemberCount').textContent=String(Object.keys(server.members||{}).length||Object.keys(state.serverMembers||{}).length||1);
  document.getElementById('serverJoinChannelCount').textContent=String(Object.keys(server.channels||{}).length||3);
  document.getElementById('serverJoinRankCount').textContent=String(Object.keys(server.ranks||{}).length||0);
  document.getElementById('serverJoinStory').textContent=server.description||server.welcomeMessage||'A community built around shared interests, ideas, and good conversations.';
  const inviteCardContainer=document.getElementById('serverJoinInviteCard');
  if(inviteCardContainer){
    inviteCardContainer.replaceChildren();
    const inviteCard=serverInviteMarkup(server);
    const inviteButton=inviteCard.querySelector('.server-invite-join');
    if(inviteButton){
      inviteButton.textContent='Joined';
      inviteButton.disabled=true;
      inviteButton.classList.add('is-joined');
    }
    inviteCardContainer.append(inviteCard);
  }
  experience.hidden=false;
  const scroll=experience.querySelector('.server-join-scroll');
  if(scroll)scroll.scrollTop=0;
  document.body.classList.add('server-join-open');
  requestAnimationFrame(()=>experience.classList.add('is-visible'));
  const close=()=>{
    experience.classList.remove('is-visible');
    document.body.classList.remove('server-join-open');
    window.setTimeout(()=>{experience.hidden=true;},420);
  };
  document.getElementById('serverJoinClose').onclick=close;
  const enter=document.getElementById('serverJoinEnter');
  enter.disabled=false;
  enter.onclick=async()=>{
    enter.disabled=true;
    try{
      if(typeof onJoin==='function')await onJoin();
      if(!state.server||String(state.server.code).toUpperCase()!==String(server.code).toUpperCase()){
        state.server=state.servers.find(item=>String(item.code).toUpperCase()===String(server.code).toUpperCase())||server;
      }
      if(!state.server)throw new Error('The server could not be opened.');
      close();
      window.setTimeout(()=>els.messageInput?.focus(),440);
    }catch(error){
      enter.disabled=false;
      showError(error.message||'Could not join this server.');
    }
  };
}
async function openJoinServerModal(inviteCode = '') {
  els.modalTitle.textContent='Join a server';
  const modalCard=els.modal.querySelector('.modal-card');
  modalCard?.classList.remove('sektor-shop-modal','sektor-profile-modal','sektor-server-setup-modal','sektor-server-settings-modal','sektor-server-join-modal');
  modalCard?.classList.add('sektor-server-join-modal');
  els.modalBody.innerHTML='<header class="server-join-hero"><div><span>SEKTOR / JOIN</span><strong>Step into a world.</strong><small>Enter an invite code to preview the server exactly as it appears in a /code: message.</small></div><b>01</b></header><div class="server-join-layout"><section><label class="modal-label" for="joinCode">Server invite code</label><div class="server-join-code-row"><input id="joinCode" class="modal-input" maxlength="20" placeholder="Paste invite code" autocomplete="off"><button id="confirmJoin" class="primary-btn" type="button">Preview server <span aria-hidden="true">↗</span></button></div><div id="modalError" class="error"></div><div class="server-join-note"><i></i><span>INVITE VERIFIED LOCALLY</span></div><div id="serverJoinResolvedCard" class="server-join-resolved-card"></div></section><aside><span>LIVE PREVIEW</span><div class="server-join-preview"><div class="server-join-preview-grid"></div><b id="serverJoinPreviewIcon">S</b><strong id="serverJoinPreviewName">Your server</strong><small id="serverJoinPreviewCode">INVITE / ----</small></div></aside></div>';
  els.modal.hidden=false;
  const codeInput=document.getElementById('joinCode');
  const confirm=document.getElementById('confirmJoin');
  const error=document.getElementById('modalError');
  const previewName=document.getElementById('serverJoinPreviewName');
  const previewCode=document.getElementById('serverJoinPreviewCode');
  const previewIcon=document.getElementById('serverJoinPreviewIcon');
  const resolvedCard=document.getElementById('serverJoinResolvedCard');
  codeInput.value=inviteCode;
  const updatePreview=()=>{
    const code=codeInput.value.trim().toUpperCase();
    previewCode.textContent='INVITE / '+(code||'----');
    previewIcon.textContent=(code||'S').slice(0,2);
  };
  codeInput.addEventListener('input',updatePreview);
  updatePreview();
  codeInput.focus();
  confirm.onclick=async()=>{
    const code=codeInput.value.trim().toUpperCase();
    error.textContent='';
    if(!code){error.textContent='Enter an invite code.';return;}
    confirm.disabled=true;
    try{
      const local=localServers().find(server=>String(server.code).toUpperCase()===code);
      const snap=local?null:await db.ref('serverMeta/'+safe(code)).get();
      if(!local&&!snap.exists())throw new Error('Server not found.');
      const joinedServer=local||{code,...snap.val()};
      previewName.textContent=joinedServer.name||'Your server';
      previewIcon.textContent=(joinedServer.name||code).slice(0,2).toUpperCase();
      resolvedCard.replaceChildren(serverInviteMarkup(joinedServer));
      const inviteJoin=resolvedCard.querySelector('.server-invite-join');
      if(inviteJoin){
        inviteJoin.textContent='Join server';
        inviteJoin.onclick=async()=>{
          inviteJoin.disabled=true;
          try{
            await joinResolvedServer(joinedServer);
          }catch(joinError){
            inviteJoin.disabled=false;
            error.textContent=joinError.message||'Could not join server.';
          }
        };
      }
      confirm.disabled=false;
      confirm.textContent='Preview updated';
      confirm.disabled=true;
    }catch(joinError){
      error.textContent=joinError.message||'Could not join server.';
      confirm.disabled=false;
    }
  };
}

async function joinResolvedServer(server) {
  if(!server||!server.code)throw new Error('Server invite is unavailable.');
  unmarkServerLeft(server.code);
  state.servers=[...state.servers.filter(item=>String(item.code).toUpperCase()!==String(server.code).toUpperCase()),server];
  state.server=server;
  const joined=JSON.parse(localStorage.getItem('vusServersJoined')||'[]');
  localStorage.setItem('vusServersJoined',JSON.stringify([...new Set([...joined.map(code=>String(code).toUpperCase()),String(server.code).toUpperCase()])]));
  renderServerRail();
  els.modal.hidden=true;
  await selectServer(server.code);
}
const profileThemeOptions=[
  {id:'nexus',name:'Nexus Night',colors:['#65e6ad','#101820'],description:'Graphite with mint highlights'},
  {id:'gold',name:'Sektor Gold',colors:['#ffd66b','#20170a'],description:'Imperial gold, black, and molten highlights'},
  {id:'rainbow',name:'Rainbow',colors:['#ff668f','#51c7dc'],description:'Prismatic accents over midnight'},
  {id:'ocean',name:'Ocean',colors:['#82c8ff','#0c1623'],description:'Deep blue and clear cyan'},
  {id:'daylight',name:'Daylight',colors:['#187a5e','#e9eff1'],description:'Bright, cool green-gray'},
  {id:'ember',name:'Ember',colors:['#ff9d55','#211711'],description:'Warm copper on charcoal'},
  {id:'forest',name:'Forest',colors:['#8bdb8a','#0b1512'],description:'Deep woodland green'},
  {id:'lavender',name:'Lavender',colors:['#c4a7ff','#15131b'],description:'Soft violet and graphite'},
  {id:'rose',name:'Rose',colors:['#ff8eae','#170f15'],description:'Rose light over plum'},
  {id:'femboy-furry',name:'Femboy Furry',colors:['#ff9dcc','#201624'],description:'Pastel pink, lavender, and mint accents'},
  {id:'synthwave',name:'Synthwave',colors:['#65eddf','#11182b'],description:'Electric cyan and midnight'},
  {id:'phen228',name:'Phen-228 Signal Horror',colors:['#ff3047','#060506'],description:'Red-black static signal'},
  {id:'signalblue',name:'Signal Blue',colors:['#3de4ff','#061426'],description:'Ice-blue signal and pulsing lights'},
  {id:'onyx',name:'Onyx',colors:['#d7e0ec','#090b10'],description:'Monochrome graphite and silver'},
  {id:'arctic',name:'Arctic',colors:['#3486bd','#e7f2f6'],description:'Clear blue over cool white'},
  {id:'cobalt',name:'Cobalt',colors:['#7d9bff','#080f28'],description:'Electric blue and deep navy'},
  {id:'citrus',name:'Citrus',colors:['#f1d45a','#17170c'],description:'Signal yellow and ink'},
  {id:'paper',name:'Paper',colors:['#347d87','#e9edef'],description:'Cool light gray and teal'}
];
const profileThemeNames=profileThemeOptions.map(theme=>theme.id);
const profileCoverOptions=[
  {id:'gamer',name:'Gamer',motif:'✦  ◈  ✧'},
  {id:'night-owl',name:'Night owl',motif:'☾  ✧  ·'},
  {id:'singer',name:'Singer',motif:'♫  ♪  ♫'},
  {id:'bunnies',name:'Bunnies',motif:'♡  ✿  ♡'}
];
const sektorTiers=[
  {id:'spark',name:'Spark',price:500,level:1,tag:'Entry',perks:['Custom profile emoji','Server Boost custom emoji','Small upload boost','Profile badge']},
  {id:'pulse',name:'Pulse',price:1200,level:2,tag:'Core',perks:['Everything in Spark','Use owned custom emojis in other servers','HD streaming','Larger uploads','Custom themes']},
  {id:'nova',name:'Nova',price:2500,level:3,tag:'Top-tier',perks:['Everything in Pulse','Extra server/group boosts','Early access','Maximum upload limits','Animated banners']}
];
const sektorCosmetics=[
  {id:'ring-mint',category:'Avatar ring',name:'Mint Pulse',price:120,preview:'ring-mint',rarity:'Rare'},
  {id:'ring-aurora',category:'Avatar ring',name:'Aurora',price:180,preview:'ring-aurora',rarity:'Epic'},
  {id:'ring-cosmic',category:'Avatar ring',name:'Cosmic Orbit',price:240,preview:'ring-cosmic',rarity:'Legendary'},
  {id:'ring-rose',category:'Avatar ring',name:'Rose Circuit',price:160,preview:'ring-rose',rarity:'Rare'},
  {id:'ring-cobalt',category:'Avatar ring',name:'Cobalt Circuit',price:160,preview:'ring-cobalt',rarity:'Rare'},
  {id:'ring-gold',category:'Avatar ring',name:'Golden Halo',price:210,preview:'ring-gold',rarity:'Epic'},
  {id:'ring-void',category:'Avatar ring',name:'Void Ring',price:280,preview:'ring-void',rarity:'Legendary'},
  {id:'ring-rainbow',category:'Avatar ring',name:'Prism Ring',price:320,preview:'ring-rainbow',rarity:'Mythic'},
  {id:'effect-sparkles',category:'Profile effect',name:'Sparkles',price:150,preview:'effect-sparkles',rarity:'Rare'},
  {id:'effect-glitch',category:'Profile effect',name:'Signal Glitch',price:220,preview:'effect-glitch',rarity:'Epic'},
  {id:'effect-pulse',category:'Profile effect',name:'Accent Pulse',price:130,preview:'effect-pulse',rarity:'Rare'},
  {id:'effect-hearts',category:'Profile effect',name:'Heart Shower',price:190,preview:'effect-hearts',rarity:'Rare'},
  {id:'effect-lightning',category:'Profile effect',name:'Lightning',price:260,preview:'effect-lightning',rarity:'Legendary'},
  {id:'effect-bubbles',category:'Profile effect',name:'Bubble Drift',price:170,preview:'effect-bubbles',rarity:'Epic'},
  {id:'effect-comet',category:'Profile effect',name:'Comet Trail',price:290,preview:'effect-comet',rarity:'Legendary'},
  {id:'effect-snow',category:'Profile effect',name:'Frostfall',price:200,preview:'effect-snow',rarity:'Epic'},
  {id:'name-rainbow',category:'Name effect',name:'Rainbow Name',price:200,preview:'name-rainbow',rarity:'Epic'},
  {id:'name-glow',category:'Name effect',name:'Lunar Glow',price:140,preview:'name-glow',rarity:'Rare'},
  {id:'name-neon',category:'Name effect',name:'Neon Sign',price:230,preview:'name-neon',rarity:'Epic'},
  {id:'name-chrome',category:'Name effect',name:'Chrome Letters',price:250,preview:'name-chrome',rarity:'Legendary'},
  {id:'name-gold',category:'Name effect',name:'Gold Inlay',price:280,preview:'name-gold',rarity:'Legendary'},
  {id:'name-gradient',category:'Name effect',name:'Nova Gradient',price:190,preview:'name-gradient',rarity:'Rare'},
  {id:'name-ice',category:'Name effect',name:'Ice Crystal',price:210,preview:'name-ice',rarity:'Epic'},
  {id:'banner-stars',category:'Banner effect',name:'Starfall',price:160,preview:'banner-stars',rarity:'Rare'},
  {id:'banner-rgb',category:'Banner effect',name:'RGB Drift',price:260,preview:'banner-rgb',rarity:'Epic'},
  {id:'banner-sunset',category:'Banner effect',name:'Electric Sunset',price:180,preview:'banner-sunset',rarity:'Rare'},
  {id:'banner-ocean',category:'Banner effect',name:'Deep Ocean',price:190,preview:'banner-ocean',rarity:'Rare'},
  {id:'banner-forest',category:'Banner effect',name:'Mystic Forest',price:210,preview:'banner-forest',rarity:'Epic'},
  {id:'banner-aurora',category:'Banner effect',name:'Polar Aurora',price:300,preview:'banner-aurora',rarity:'Legendary'},
  {id:'banner-ember',category:'Banner effect',name:'Ember Storm',price:270,preview:'banner-ember',rarity:'Legendary'},
  {id:'banner-city',category:'Banner effect',name:'Midnight City',price:230,preview:'banner-city',rarity:'Epic'},
  {id:'card-glass',category:'Card theme',name:'Frosted Glass',price:180,preview:'card-glass',rarity:'Rare'},
  {id:'card-neon',category:'Card theme',name:'Neon Grid',price:260,preview:'card-neon',rarity:'Epic'},
  {id:'card-galaxy',category:'Card theme',name:'Deep Galaxy',price:320,preview:'card-galaxy',rarity:'Legendary'},
  {id:'card-floral',category:'Card theme',name:'Floral Ink',price:210,preview:'card-floral',rarity:'Rare'},
  {id:'card-synth',category:'Card theme',name:'Synthwave',price:290,preview:'card-synth',rarity:'Epic'},
  {id:'card-minimal',category:'Card theme',name:'Obsidian Minimal',price:140,preview:'card-minimal',rarity:'Rare'},
  {id:'bio-terminal',category:'Bio style',name:'Terminal Bio',price:120,preview:'bio-terminal',rarity:'Rare'},
  {id:'bio-glass',category:'Bio style',name:'Glass Panel',price:160,preview:'bio-glass',rarity:'Rare'},
  {id:'bio-neon',category:'Bio style',name:'Neon Bio',price:220,preview:'bio-neon',rarity:'Epic'},
  {id:'bio-scroll',category:'Bio style',name:'Ancient Scroll',price:250,preview:'bio-scroll',rarity:'Legendary'},
  {id:'emote-spark',category:'Profile emote',name:'Spark Buddy',price:100,preview:'emote-spark',rarity:'Common'},
  {id:'emote-ghost',category:'Profile emote',name:'Little Ghost',price:180,preview:'emote-ghost',rarity:'Rare'},
  {id:'emote-fire',category:'Profile emote',name:'Fire Spirit',price:220,preview:'emote-fire',rarity:'Epic'},
  {id:'emote-cat',category:'Profile emote',name:'Cyber Cat',price:260,preview:'emote-cat',rarity:'Epic'},
  {id:'emote-dragon',category:'Profile emote',name:'Pocket Dragon',price:340,preview:'emote-dragon',rarity:'Mythic',description:'A legendary companion with ember-wing motion.'},
  {id:'ring-supernova',category:'Avatar ring',name:'Supernova Halo',price:480,preview:'ring-rainbow',rarity:'Mythic',description:'A full-spectrum stellar ring forged for maximum profile impact.'},
  {id:'ring-emerald',category:'Avatar ring',name:'Emerald Eclipse',price:390,preview:'ring-mint',rarity:'Legendary',description:'Deep emerald energy with a luminous eclipse pulse.'},
  {id:'effect-nova',category:'Profile effect',name:'Nova Burst',price:420,preview:'effect-lightning',rarity:'Mythic',description:'Explosive starbursts orbit your entire profile.'},
  {id:'effect-aurora',category:'Profile effect',name:'Aurora Veil',price:360,preview:'effect-aurora',rarity:'Legendary',description:'A flowing polar-light veil with prismatic particles.'},
  {id:'name-starlight',category:'Name effect',name:'Starlight Script',price:360,preview:'name-ice',rarity:'Legendary',description:'Crystal-white name lettering wrapped in starlight.'},
  {id:'name-ember',category:'Name effect',name:'Ember Signature',price:330,preview:'name-gold',rarity:'Legendary',description:'Molten-gold letters that glow like a heated signature.'},
  {id:'banner-cosmos',category:'Banner effect',name:'Cosmos Horizon',price:440,preview:'banner-aurora',rarity:'Mythic',description:'Animated nebula light across your profile banner.'},
  {id:'banner-vortex',category:'Banner effect',name:'Vortex Signal',price:380,preview:'banner-rgb',rarity:'Legendary',description:'A pulsing RGB vortex for elite profile covers.'},
  {id:'card-prismatic',category:'Card theme',name:'Prismatic Obsidian',price:460,preview:'card-galaxy',rarity:'Mythic',description:'Obsidian glass fractured with moving spectral color.'},
  {id:'bio-constellation',category:'Bio style',name:'Constellation Bio',price:390,preview:'bio-neon',rarity:'Legendary',description:'A neon constellation frame for About Me text.'},
  {id:'emote-angel',category:'Profile emote',name:'Nova Angel',price:420,preview:'emote-angel',rarity:'Mythic',description:'A radiant angel emote with orbiting halo effects.'},
  {id:'emote-pixel',category:'Profile emote',name:'Pixel Phantom',price:310,preview:'emote-pixel',rarity:'Legendary',description:'A glitching retro phantom that floats beside your profile.'}
];
function normalizeProfileCover(value) {
  return profileCoverOptions.some(option=>option.id===value)?value:'gamer';
}
function normalizeProfileHex(value,fallback) {
  return /^#[0-9a-f]{6}$/i.test(String(value||''))?String(value):fallback;
}
function normalizeProfileBannerPosition(value) {
  return ['left','center','right'].includes(value)?value:'center';
}
function profileCustomizationDefaults(user={}) {
  return {
    displayName:String(user.displayName||user.username||'').slice(0,32),
    pronouns:String(user.pronouns||'').slice(0,24),
    statusText:String(user.statusText||'').slice(0,80),
    profileBanner:String(user.profileBanner||''),
    profileBannerPosition:normalizeProfileBannerPosition(user.profileBannerPosition),
    accentColor:normalizeProfileHex(user.accentColor,'#65e6ad'),
    cardColor:normalizeProfileHex(user.cardColor,'#303642'),
    profileLink:String(user.profileLink||'').slice(0,200),
    location:String(user.location||'').slice(0,60),
    timezone:String(user.timezone||'').slice(0,40),
    interests:String(user.interests||'').slice(0,120),
    birthday:String(user.birthday||'').slice(0,20),
    featuredEmojis:Array.isArray(user.featuredEmojis)?user.featuredEmojis.slice(0,4).filter(value=>typeof value==='string').map(value=>value.slice(0,8)):[],
    profileLayout:['classic','compact','split'].includes(user.profileLayout)?user.profileLayout:'classic',
    profilePrivate:user.profilePrivate===true,
    wishlist:Array.isArray(user.wishlist)?user.wishlist.filter(item=>item&&typeof item==='object'&&item.id).slice(0,100):[],
    wishlist:Array.isArray(user.wishlist)?user.wishlist.filter(item=>item&&typeof item==='object'&&item.id).slice(0,100):[],
    cosmetics:Array.isArray(user.cosmetics)?user.cosmetics.filter(id=>sektorCosmetics.some(item=>item.id===id)).slice(0,20):[],
    equippedCosmetics:typeof user.equippedCosmetics==='object'&&user.equippedCosmetics?{
      ring:typeof user.equippedCosmetics.ring==='string'?user.equippedCosmetics.ring:'',
      effect:typeof user.equippedCosmetics.effect==='string'?user.equippedCosmetics.effect:'',
      name:typeof user.equippedCosmetics.name==='string'?user.equippedCosmetics.name:'',
      banner:typeof user.equippedCosmetics.banner==='string'?user.equippedCosmetics.banner:'',
      card:typeof user.equippedCosmetics.card==='string'?user.equippedCosmetics.card:'',
      bio:typeof user.equippedCosmetics.bio==='string'?user.equippedCosmetics.bio:'',
      emote:typeof user.equippedCosmetics.emote==='string'?user.equippedCosmetics.emote:''
    }:{ring:'',effect:'',name:'',banner:'',card:'',bio:'',emote:''},
    sektorCredits:Number.isFinite(Number(user.sektorCredits))?Math.max(0,Math.floor(Number(user.sektorCredits))):
      (Number.isFinite(Number(user.shopCredits))?Math.max(0,Math.floor(Number(user.shopCredits))):500),
    membershipTier:['spark','pulse','nova'].includes(user.membershipTier)?user.membershipTier:'',
    shopCredits:Number.isFinite(Number(user.shopCredits))?Math.max(0,Math.floor(Number(user.shopCredits))):500
  };
}
function profileThemeStorageKey(user=state.user) { return user?'vusTheme_'+safe(user.key):''; }
function currentProfileTheme(user=state.user) {
  const key=profileThemeStorageKey(user);
  const saved=key?localStorage.getItem(key):'';
  const theme=saved||user?.theme||'nexus';
  return profileThemeNames.includes(theme)?theme:'nexus';
}
function applyProfileTheme(theme=currentProfileTheme()) {
  clearTimeout(glassThemeTimer);
  glassThemeTimer=0;
  const glassRecord=state.server?.glassTheme;
  const glassUnlockedFlag=glassRecord===true||glassRecord?.unlocked===true;
  const glassExpiresAt=Number(glassRecord?.expiresAt||(
    glassRecord?.unlockedAt?Number(glassRecord.unlockedAt)+60000:0
  ));
  const glassUnlocked=glassUnlockedFlag&&(!glassExpiresAt||glassExpiresAt>Date.now());
  if (glassUnlocked&&glassExpiresAt) {
    glassThemeTimer=window.setTimeout(()=>{
      glassThemeTimer=0;
      applyProfileTheme();
    },Math.max(0,glassExpiresAt-Date.now()));
  }
  document.documentElement.dataset.theme=glassUnlocked?'glass':profileThemeNames.includes(theme)?theme:'nexus';
}
const messageTextEffects=['solid','gradient','rgb'];
const messageFonts=['system','rounded','serif','mono'];
const messageBubbleStyles=['none','soft','gradient','outline','glow','rgb'];
const messageBubbleShapes=['square','rounded','pill'];
function messageStyleStorageKey(user=state.user) { return user?'vusMessageStyle_'+safe(user.key):''; }
function normalizeMessageStyle(value) {
  const style=value&&typeof value==='object'?value:{};
  const validColor=color=>typeof color==='string'&&/^#[0-9a-f]{6}$/i.test(color);
  return {
    effect:messageTextEffects.includes(style.effect)?style.effect:'solid',
    font:messageFonts.includes(style.font)?style.font:'system',
    colorA:validColor(style.colorA)?style.colorA:'#65e6ad',
    colorB:validColor(style.colorB)?style.colorB:'#79a9ff',
    bubbleStyle:messageBubbleStyles.includes(style.bubbleStyle)?style.bubbleStyle:'soft',
    bubbleShape:messageBubbleShapes.includes(style.bubbleShape)?style.bubbleShape:'rounded',
    bubbleColorA:validColor(style.bubbleColorA)?style.bubbleColorA:'#14211c',
    bubbleColorB:validColor(style.bubbleColorB)?style.bubbleColorB:'#1a2a36',
    bubbleBorder:validColor(style.bubbleBorder)?style.bubbleBorder:'#65e6ad',
    bubbleOpacity:Number.isFinite(Number(style.bubbleOpacity))?Math.max(0,Math.min(70,Number(style.bubbleOpacity))):24
  };
}
function currentMessageStyle(user=state.user) {
  const key=messageStyleStorageKey(user);
  try {
    const saved=key?JSON.parse(localStorage.getItem(key)||'null'):null;
    return normalizeMessageStyle(saved||user?.messageStyle);
  } catch(error) { return normalizeMessageStyle(user?.messageStyle); }
}
function openProfileModal() {
  if (!state.user) return;
  state.user.avatar=state.user.avatar||'';
  Object.assign(state.user,profileCustomizationDefaults(state.user));
  const modalCard=els.modal.querySelector('.modal-card');
  modalCard?.classList.remove('sektor-shop-modal','sektor-server-setup-modal','sektor-server-settings-modal','sektor-server-join-modal');
  modalCard?.classList.add('sektor-profile-modal');
  els.modalTitle.textContent='Your profile';
  els.modalBody.innerHTML='<header class="profile-modal-hero"><div><span>SEKTOR / PROFILE</span><strong>Shape your identity.</strong><small>Avatar, profile details, workspace theme, and message style.</small></div><b>01</b></header><div class="profile-modal-layout"><aside class="profile-modal-sidebar"><div class="profile-modal-avatar"><img id="profilePreview" class="profile-preview" src="'+esc(state.user.avatar)+'" alt=""><span>AVATAR</span></div><label class="modal-label" for="profileFile">Profile picture</label><input id="profileFile" class="profile-file" type="file" accept="image/*"></aside><section class="profile-modal-editor"><div id="profileCustomAnchor"></div><label class="modal-label" for="profileTheme">Color theme</label><select id="profileTheme" class="modal-input"><option value="nexus">Nexus Night</option><option value="ocean">Ocean</option><option value="daylight">Daylight</option><option value="ember">Ember</option><option value="forest">Forest</option><option value="lavender">Lavender</option><option value="rose">Rose</option><option value="femboy-furry">Femboy Furry</option><option value="synthwave">Synthwave</option><option value="phen228">Phen-228 Signal Horror</option><option value="paper">Paper</option></select><label class="modal-label" for="messageTextEffect">Message text effect</label><select id="messageTextEffect" class="modal-input"><option value="solid">Single color</option><option value="gradient">Two-color gradient</option><option value="rgb">Smooth RGB cycle</option></select><div class="message-style-colors"><label class="modal-label">Text color A<input id="messageColorA" class="modal-color" type="color"></label><label class="modal-label">Text color B<input id="messageColorB" class="modal-color" type="color"></label></div><label class="modal-label" for="messageFont">Message font</label><select id="messageFont" class="modal-input"><option value="system">System sans</option><option value="rounded">Rounded sans</option><option value="serif">Serif</option><option value="mono">Monospace</option></select><label class="modal-label" for="messageBubbleStyle">Bubble style</label><select id="messageBubbleStyle" class="modal-input"><option value="none">No bubble</option><option value="soft">Soft fill</option><option value="gradient">Gradient fill</option><option value="outline">Outline</option><option value="glow">Glow</option></select><div class="message-style-colors"><label class="modal-label">Bubble fill A<input id="bubbleColorA" class="modal-color" type="color"></label><label class="modal-label">Bubble fill B<input id="bubbleColorB" class="modal-color" type="color"></label><label class="modal-label">Bubble edge<input id="bubbleBorder" class="modal-color" type="color"></label></div><label class="modal-label" for="messageBubbleOpacity">Bubble strength <input id="messageBubbleOpacity" type="range" min="0" max="70" step="1"></label><label class="modal-label" for="messageBubbleShape">Bubble corners</label><select id="messageBubbleShape" class="modal-input"><option value="square">Square</option><option value="rounded">Rounded</option><option value="pill">Pill</option></select><div class="message-style-preview" aria-live="polite"><small>MESSAGE PREVIEW</small><span id="messageStylePreview">Your message, your style.</span></div><div id="modalError" class="error"></div><button id="saveProfile" class="primary-btn" type="button">Save profile</button></section></div>';
  const customLabel=document.createElement('div');
  customLabel.className='modal-label';
  customLabel.textContent='Profile details';
  const customGrid=document.createElement('div');
  customGrid.className='profile-custom-grid';
  const displayInput=document.createElement('input');
  displayInput.className='modal-input';
  displayInput.maxLength=32;
  displayInput.value=state.user.displayName||state.user.username||'';
  displayInput.placeholder='Display name';
  const pronounsInput=document.createElement('input');
  pronounsInput.className='modal-input';
  pronounsInput.maxLength=24;
  pronounsInput.value=state.user.pronouns||'';
  pronounsInput.placeholder='Pronouns';
  const statusInput=document.createElement('input');
  statusInput.className='modal-input';
  statusInput.maxLength=80;
  statusInput.value=state.user.statusText||'';
  statusInput.placeholder='Custom status';
  const linkInput=document.createElement('input');
  linkInput.className='modal-input';
  linkInput.type='url';
  linkInput.maxLength=200;
  linkInput.value=state.user.profileLink||'';
  linkInput.placeholder='Profile or website link';
  const locationInput=document.createElement('input');
  locationInput.className='modal-input';
  locationInput.maxLength=60;
  locationInput.value=state.user.location||'';
  locationInput.placeholder='Location';
  const timezoneInput=document.createElement('input');
  timezoneInput.className='modal-input';
  timezoneInput.maxLength=40;
  timezoneInput.value=state.user.timezone||'';
  timezoneInput.placeholder='Timezone';
  const interestsInput=document.createElement('input');
  interestsInput.className='modal-input';
  interestsInput.maxLength=120;
  interestsInput.value=state.user.interests||'';
  interestsInput.placeholder='Interests, separated by commas';
  const birthdayInput=document.createElement('input');
  birthdayInput.className='modal-input';
  birthdayInput.type='date';
  birthdayInput.value=/^\d{4}-\d{2}-\d{2}$/.test(state.user.birthday||'')?state.user.birthday:'';
  const layoutLabel=document.createElement('label');
  layoutLabel.className='modal-label';
  layoutLabel.textContent='Card layout';
  const layoutInput=document.createElement('select');
  layoutInput.className='modal-input';
  layoutInput.innerHTML='<option value="classic">Classic</option><option value="compact">Compact</option><option value="split">Split details</option>';
  layoutInput.value=['classic','compact','split'].includes(state.user.profileLayout)?state.user.profileLayout:'classic';
  const emojiLabel=document.createElement('label');
  emojiLabel.className='modal-label';
  emojiLabel.textContent='Featured emoji';
  const emojiInput=document.createElement('input');
  emojiInput.className='modal-input';
  emojiInput.maxLength=32;
  emojiInput.value=(state.user.featuredEmojis||[]).join(' ');
  emojiInput.placeholder='🎮  🎧  ✨';
  customGrid.append(displayInput,pronounsInput,statusInput,linkInput,locationInput,timezoneInput,interestsInput,birthdayInput,layoutLabel,layoutInput,emojiLabel,emojiInput);
  const wishlistLabel=document.createElement('div');
  wishlistLabel.className='modal-label';
  wishlistLabel.textContent='Profile wishlist';
  const wishlistGrid=document.createElement('div');
  wishlistGrid.className='profile-wishlist-grid';
  const renderProfileWishlist=()=>{
    const items=loadWishlist(state.user.key);
    wishlistGrid.replaceChildren();
    if(!items.length){
      const empty=document.createElement('div');
      empty.className='profile-wishlist-empty';
      empty.textContent='No wishlist items yet. Add them from Sektor Shop.';
      wishlistGrid.append(empty);
      return;
    }
    items.forEach(item=>{
      const row=document.createElement('article');
      row.className='profile-wishlist-row';
      row.innerHTML='<div><strong>'+esc(item.name||'Wishlist item')+'</strong><small>'+esc(item.category||'Cosmetic')+' · '+Number(item.price||0)+' ◆</small></div>';
      const remove=document.createElement('button');
      remove.type='button';
      remove.textContent='Remove';
      remove.onclick=()=>{
        saveWishlist(loadWishlist(state.user.key).filter(entry=>entry.id!==item.id));
        renderProfileWishlist();
      };
      row.append(remove);
      wishlistGrid.append(row);
    });
  };
  renderProfileWishlist();
  const privacyLabel=document.createElement('label');
  privacyLabel.className='profile-privacy-toggle';
  privacyLabel.innerHTML='<span><strong>Friends-only profile</strong><small>Hide your full bio from non-friends</small></span>';
  const privacyInput=document.createElement('input');
  privacyInput.type='checkbox';
  privacyInput.checked=state.user.profilePrivate===true;
  privacyInput.setAttribute('aria-label','Friends-only full bio');
  privacyLabel.append(privacyInput);
  const bannerLabel=document.createElement('label');
  bannerLabel.className='modal-label';
  bannerLabel.htmlFor='profileBannerFile';
  bannerLabel.textContent='Profile banner';
  const bannerInput=document.createElement('input');
  bannerInput.id='profileBannerFile';
  bannerInput.className='profile-file';
  bannerInput.type='file';
  bannerInput.accept='image/*';
  const bannerPositionLabel=document.createElement('label');
  bannerPositionLabel.className='modal-label';
  bannerPositionLabel.htmlFor='profileBannerPosition';
  bannerPositionLabel.textContent='Banner focal position';
  const bannerPosition=document.createElement('select');
  bannerPosition.id='profileBannerPosition';
  bannerPosition.className='modal-input';
  bannerPosition.innerHTML='<option value="left">Left</option><option value="center">Center</option><option value="right">Right</option>';
  bannerPosition.value=state.user.profileBannerPosition||'center';
  const colorGrid=document.createElement('div');
  colorGrid.className='profile-color-grid';
  const accentInput=document.createElement('input');
  accentInput.type='color';
  accentInput.className='modal-color';
  accentInput.value=normalizeProfileHex(state.user.accentColor,'#65e6ad');
  const cardInput=document.createElement('input');
  cardInput.type='color';
  cardInput.className='modal-color';
  cardInput.value=normalizeProfileHex(state.user.cardColor,'#303642');
  colorGrid.innerHTML='<label class="modal-label">Accent color</label><label class="modal-label">Card color</label>';
  colorGrid.children[0].appendChild(accentInput);
  colorGrid.children[1].appendChild(cardInput);
  const coverLabel=document.createElement('div');
  coverLabel.className='modal-label';
  coverLabel.textContent='Profile card style';
  const coverChoices=document.createElement('div');
  coverChoices.className='profile-cover-choices';
  const coverPreview=document.createElement('div');
  coverPreview.className='profile-cover';
  const coverMotif=document.createElement('span');
  coverMotif.className='profile-cover-motif';
  coverMotif.setAttribute('aria-hidden','true');
  coverPreview.append(coverMotif);
  const profileCard=document.createElement('article');
  profileCard.className='profile-card-preview';
  const avatarPreview=document.createElement('div');
  avatarPreview.className='profile-card-avatar';
  const identity=document.createElement('div');
  identity.className='profile-card-identity';
  const displayName=document.createElement('strong');
  const userId=document.createElement('small');
  const profilePronouns=document.createElement('small');
  profilePronouns.className='profile-card-pronouns';
  const profileStatus=document.createElement('small');
  profileStatus.className='profile-card-status';
  const profileExtras=document.createElement('div');
  profileExtras.className='profile-card-extras';
  const profilePrivacyPreview=document.createElement('small');
  profilePrivacyPreview.className='profile-card-privacy';
  identity.append(displayName,userId,profilePronouns,profileStatus,profileExtras,profilePrivacyPreview);
  const aboutPreview=document.createElement('section');
  aboutPreview.className='profile-card-about';
  const aboutHeading=document.createElement('strong');
  aboutHeading.textContent='About Me';
  const bioPreviewContent=document.createElement('div');
  bioPreviewContent.className='public-profile-bio';
  aboutPreview.append(aboutHeading,bioPreviewContent);
  profileCard.append(coverPreview,avatarPreview,identity,aboutPreview);
  for(const option of profileCoverOptions) {
    const choice=document.createElement('button');
    choice.type='button';
    choice.className='profile-cover-choice';
    choice.dataset.cover=option.id;
    choice.setAttribute('aria-label',option.name+' profile cover');
    const swatch=document.createElement('span');
    swatch.className='profile-cover-swatch profile-cover-'+option.id;
    swatch.setAttribute('aria-hidden','true');
    const name=document.createElement('span');
    name.textContent=option.name;
    choice.append(swatch,name);
    choice.addEventListener('click',()=>{
      state.user.profileCover=option.id;
      updateBioEditor();
    });
    coverChoices.append(choice);
  }
  const updateBioEditor=()=>{
    const selectedCover=normalizeProfileCover(state.user.profileCover);
    const coverOption=profileCoverOptions.find(option=>option.id===selectedCover);
    coverPreview.className='profile-cover profile-cover-'+selectedCover;
    if(state.user.equippedCosmetics?.banner)coverPreview.classList.add('cosmetic-banner-'+state.user.equippedCosmetics.banner);
    coverMotif.textContent=coverOption.motif;
    const bannerSource=coverPreview.dataset.bannerValue||state.user.profileBanner||'';
    if(bannerSource) {
      coverPreview.style.backgroundImage='linear-gradient(rgba(5,10,18,.12),rgba(5,10,18,.38)),url('+bannerSource+')';
      coverPreview.style.backgroundSize='cover';
      coverPreview.style.backgroundPosition=bannerPosition.value+' 50%';
    } else {
      coverPreview.style.backgroundImage='';
      coverPreview.style.backgroundSize='';
      coverPreview.style.backgroundPosition='';
    }
    profileCard.style.setProperty('--profile-accent',accentInput.value);
    profileCard.style.setProperty('--profile-card-color',cardInput.value);
    profileCard.dataset.profileLayout=layoutInput.value;
    profileCard.dataset.cardTheme=state.user.equippedCosmetics?.card||'';
    profileCard.dataset.profileEmote=state.user.equippedCosmetics?.emote||'';
    profileCard.dataset.profileEffect=state.user.equippedCosmetics?.effect||'';
    aboutPreview.className='profile-card-about '+(state.user.equippedCosmetics?.bio?'cosmetic-bio-'+state.user.equippedCosmetics.bio:'');
    coverPreview.style.setProperty('--profile-accent',accentInput.value);
    coverChoices.querySelectorAll('.profile-cover-choice').forEach(choice=>{
      choice.setAttribute('aria-pressed',String(choice.dataset.cover===selectedCover));
    });
    displayName.textContent=displayInput.value.trim()||state.user.username||'Your name';
    displayName.className=state.user.equippedCosmetics?.name?'cosmetic-name-'+state.user.equippedCosmetics.name:'';
    userId.textContent=state.user.id?'SEKTOR ID · '+state.user.id:'SEKTOR MEMBER';
    profilePronouns.textContent=pronounsInput.value.trim();
    profileStatus.textContent=statusInput.value.trim();
    const extraItems=[];
    if(locationInput.value.trim())extraItems.push('📍 '+locationInput.value.trim());
    if(timezoneInput.value.trim())extraItems.push('🕘 '+timezoneInput.value.trim());
    if(interestsInput.value.trim())extraItems.push('✦ '+interestsInput.value.trim());
    profileExtras.textContent=extraItems.join('  ·  ');
    profilePrivacyPreview.textContent=privacyInput.checked?'🔒 Friends-only bio':'Public bio';
    avatarPreview.replaceChildren();
    avatarPreview.className='profile-card-avatar';
    if(state.user.equippedCosmetics?.ring)avatarPreview.classList.add('cosmetic-ring-'+state.user.equippedCosmetics.ring);
    const avatarSource=document.getElementById('profilePreview').dataset.value||state.user.avatar;
    if(avatarSource) {
      const avatar=document.createElement('img');
      avatar.src=avatarSource;
      avatar.alt='';
      avatarPreview.append(avatar);
    } else {
      avatarPreview.textContent=String(state.user.username||'S').slice(0,1).toUpperCase();
    }
    bioPreviewContent.replaceChildren();
    if(String(state.user.bio||'').trim())appendProfileBio(bioPreviewContent,state.user.bio);
    else bioPreviewContent.textContent='About Me is edited separately.';
  };
  [displayInput,pronounsInput,statusInput,linkInput,locationInput,timezoneInput,interestsInput,birthdayInput,layoutInput,emojiInput,privacyInput,accentInput,cardInput,bannerPosition].forEach(control=>{
    control.addEventListener('input',updateBioEditor);
    control.addEventListener('change',updateBioEditor);
  });
  const profileFileInput=document.getElementById('profileFile');
  const profileCustomAnchor=document.getElementById('profileCustomAnchor');
  profileCustomAnchor.append(customLabel);
  customLabel.after(customGrid,wishlistLabel,wishlistGrid,privacyLabel,bannerLabel,bannerInput,bannerPositionLabel,bannerPosition,colorGrid,coverLabel,coverChoices,profileCard);
  bannerInput.onchange=event=>{
    const file=event.target.files[0];
    if(!file)return;
    if(file.size>2*1024*1024) {
      document.getElementById('modalError').textContent='Choose a banner under 2 MB.';
      return;
    }
    const reader=new FileReader();
    reader.onload=()=>{
      coverPreview.dataset.bannerValue=reader.result;
      updateBioEditor();
    };
    reader.readAsDataURL(file);
  };
  updateBioEditor();
  const logoutButton = document.createElement('button');
  logoutButton.id = 'logoutFromProfile';
  logoutButton.type = 'button';
  logoutButton.className = 'modal-danger profile-modal-logout';
  logoutButton.textContent = 'Log out';
  logoutButton.addEventListener('click', logoutSektorAccount);
  const profileHero=els.modalBody.querySelector('.profile-modal-hero');
  if(profileHero)profileHero.append(logoutButton);
  else els.modalBody.prepend(logoutButton);
  const preview=document.getElementById('profilePreview');
  const themeSelect=document.getElementById('profileTheme');
  const themePicker=document.createElement('div');
  themePicker.className='profile-theme-options';
  themePicker.setAttribute('role','radiogroup');
  themePicker.setAttribute('aria-label','Color theme');
  themePicker.innerHTML=profileThemeOptions.map(theme=>'<label class="profile-theme-option"><input type="radio" name="profileTheme" value="'+esc(theme.id)+'"><span class="profile-theme-swatch" aria-hidden="true" style="--theme-swatch-a:'+theme.colors[0]+';--theme-swatch-b:'+theme.colors[1]+'"></span><span class="profile-theme-option-copy"><strong>'+esc(theme.name)+'</strong><small>'+esc(theme.description)+'</small></span></label>').join('');
  themeSelect.replaceWith(themePicker);
  const themeInputs=[...themePicker.querySelectorAll('input[name="profileTheme"]')];
  const themePreview=document.createElement('div');
  themePreview.className='profile-theme-preview';
  themePreview.setAttribute('role','status');
  themePicker.insertAdjacentElement('afterend',themePreview);
  const messageEffectSelect=document.getElementById('messageTextEffect');
  const messageColorA=document.getElementById('messageColorA');
  const messageColorB=document.getElementById('messageColorB');
  const messageFontSelect=document.getElementById('messageFont');
  const bubbleStyleSelect=document.getElementById('messageBubbleStyle');
  const rgbBubbleOption=document.createElement('option');
  rgbBubbleOption.value='rgb';
  rgbBubbleOption.textContent='RGB cycle';
  bubbleStyleSelect.appendChild(rgbBubbleOption);
  const bubbleColorA=document.getElementById('bubbleColorA');
  const bubbleColorB=document.getElementById('bubbleColorB');
  const bubbleBorder=document.getElementById('bubbleBorder');
  const bubbleOpacity=document.getElementById('messageBubbleOpacity');
  const bubbleShape=document.getElementById('messageBubbleShape');
  const messagePreview=document.getElementById('messageStylePreview');
  const initialMessageStyle=currentMessageStyle();
  const initialTheme=currentProfileTheme();
  themeInputs.forEach(input=>{input.checked=input.value===initialTheme;});
  const selectedTheme=()=>themeInputs.find(input=>input.checked)?.value||'nexus';
  const updateThemePreview=()=>{
    const theme=profileThemeOptions.find(option=>option.id===selectedTheme())||profileThemeOptions[0];
    themePreview.innerHTML='<span aria-hidden="true" style="--theme-swatch-a:'+theme.colors[0]+';--theme-swatch-b:'+theme.colors[1]+'"></span><div><strong>'+theme.name+'</strong><small>'+theme.description+'</small></div>';
  };
  messageEffectSelect.value=initialMessageStyle.effect;
  messageColorA.value=initialMessageStyle.colorA;
  messageColorB.value=initialMessageStyle.colorB;
  messageFontSelect.value=initialMessageStyle.font;
  bubbleStyleSelect.value=initialMessageStyle.bubbleStyle;
  bubbleColorA.value=initialMessageStyle.bubbleColorA;
  bubbleColorB.value=initialMessageStyle.bubbleColorB;
  bubbleBorder.value=initialMessageStyle.bubbleBorder;
  bubbleOpacity.value=String(initialMessageStyle.bubbleOpacity);
  bubbleShape.value=initialMessageStyle.bubbleShape;
  applyProfileTheme(initialTheme);
  const updateMessagePreview=()=>{
    const style=normalizeMessageStyle({effect:messageEffectSelect.value,font:messageFontSelect.value,colorA:messageColorA.value,colorB:messageColorB.value,bubbleStyle:bubbleStyleSelect.value,bubbleColorA:bubbleColorA.value,bubbleColorB:bubbleColorB.value,bubbleBorder:bubbleBorder.value,bubbleOpacity:bubbleOpacity.value,bubbleShape:bubbleShape.value});
    messagePreview.dataset.textEffect=style.effect;
    messagePreview.dataset.messageFont=style.font;
    messagePreview.dataset.bubbleStyle=style.bubbleStyle;
    messagePreview.dataset.bubbleShape=style.bubbleShape;
    messagePreview.style.setProperty('--message-color-a',style.colorA);
    messagePreview.style.setProperty('--message-color-b',style.colorB);
    messagePreview.style.setProperty('--message-bubble-a',style.bubbleColorA);
    messagePreview.style.setProperty('--message-bubble-b',style.bubbleColorB);
    messagePreview.style.setProperty('--message-bubble-border',style.bubbleBorder);
    messagePreview.style.setProperty('--message-bubble-opacity',style.bubbleOpacity+'%');
  };
  if (!state.user.avatar) preview.style.display='none';
  document.getElementById('profileFile').onchange=event=>{
    const file=event.target.files[0];
    if (!file) return;
    if (file.size>2*1024*1024) {
      document.getElementById('modalError').textContent='Choose an image under 2 MB.';
      return;
    }
    const reader=new FileReader();
    reader.onload=()=>{
      preview.src=reader.result;
      preview.style.display='block';
      preview.dataset.value=reader.result;
      updateBioEditor();
    };
    reader.readAsDataURL(file);
  };
  themeInputs.forEach(input=>input.addEventListener('change',()=>{
    if (!input.checked) return;
    applyProfileTheme(input.value);
    updateThemePreview();
  }));
  updateThemePreview();
  const styleControls=[messageEffectSelect,messageColorA,messageColorB,messageFontSelect,bubbleStyleSelect,bubbleColorA,bubbleColorB,bubbleBorder,bubbleOpacity,bubbleShape];
  styleControls.forEach(control=>control.addEventListener('input',updateMessagePreview));
  styleControls.forEach(control=>control.addEventListener('change',updateMessagePreview));
  updateMessagePreview();
  const saveProfileButton=document.getElementById('saveProfile');
  saveProfileButton.onclick=async()=>{
    const avatar=preview.dataset.value||state.user.avatar||'';
    const profileCover=normalizeProfileCover(state.user.profileCover);
    const profileCustomization={
      displayName:displayInput.value.trim()||state.user.username,
      pronouns:pronounsInput.value.trim(),
      statusText:statusInput.value.trim(),
      profileBanner:coverPreview.dataset.bannerValue||state.user.profileBanner||'',
      profileBannerPosition:bannerPosition.value,
      accentColor:normalizeProfileHex(accentInput.value,'#65e6ad'),
      cardColor:normalizeProfileHex(cardInput.value,'#303642'),
      profileLink:linkInput.value.trim(),
      location:locationInput.value.trim(),
      timezone:timezoneInput.value.trim(),
      interests:interestsInput.value.trim(),
      birthday:birthdayInput.value,
      featuredEmojis:emojiInput.value.trim().split(/\s+/).filter(Boolean).slice(0,4),
      profileLayout:['classic','compact','split'].includes(layoutInput.value)?layoutInput.value:'classic',
      profilePrivate:privacyInput.checked
    };
    const error=document.getElementById('modalError');
    error.textContent='';
    saveProfileButton.disabled=true;
    try {
      await db.ref('users/'+safe(state.user.key)).update({
        avatar,
        profileCover,
        ...profileCustomization,
        wishlist:loadWishlist(state.user.key)
      });
      state.user.avatar=avatar;
      state.user.profileCover=profileCover;
      Object.assign(state.user,profileCustomization);
      state.user.theme=selectedTheme();
      state.user.messageStyle=normalizeMessageStyle({effect:messageEffectSelect.value,font:messageFontSelect.value,colorA:messageColorA.value,colorB:messageColorB.value,bubbleStyle:bubbleStyleSelect.value,bubbleColorA:bubbleColorA.value,bubbleColorB:bubbleColorB.value,bubbleBorder:bubbleBorder.value,bubbleOpacity:bubbleOpacity.value,bubbleShape:bubbleShape.value});
      localStorage.setItem(profileThemeStorageKey(),state.user.theme);
      localStorage.setItem(messageStyleStorageKey(),JSON.stringify(state.user.messageStyle));
      localStorage.setItem('vusServersSession',JSON.stringify(state.user));
      applyProfileTheme(state.user.theme);
      renderServerRail();
      els.modal.hidden=true;
      if (state.server) selectServer(state.server.code);
    } catch(saveError) {
      console.error('[Sektor] Could not save the profile.',saveError);
      error.textContent='Could not save your profile. Check your connection and try again.';
    } finally {
      saveProfileButton.disabled=false;
    }
  };
  els.modal.hidden=false;
}
function appendBioPlain(container,text) {
  String(text).split('\n').forEach((line,index)=>{
    if(index)container.appendChild(document.createElement('br'));
    container.appendChild(document.createTextNode(line));
  });
}
function appendProfileBio(container,bio) {
  const text=String(bio||'').slice(0,500);
  const tokens=/(https?:\/\/[^\s]+|\*\*[^*\n]+\*\*|~~[^~\n]+~~|\*[^*\n]+\*)/g;
  let offset=0;
  for(const match of text.matchAll(tokens)){
    appendBioPlain(container,text.slice(offset,match.index));
    const token=match[0];
    if(/^https?:\/\//i.test(token)){
      const trailing=token.match(/[.,!?;:)\]]+$/)?.[0]||'';
      const destination=token.slice(0,token.length-trailing.length);
      let url;
      try { url=new URL(destination); }
      catch(error) { appendBioPlain(container,token);offset=match.index+token.length;continue; }
      if(!['http:','https:'].includes(url.protocol)){
        appendBioPlain(container,token);
      }else{
        const link=document.createElement('a');
        link.href=url.href;
        link.target='_blank';
        link.rel='noopener noreferrer';
        link.textContent=destination;
        container.appendChild(link);
        appendBioPlain(container,trailing);
      }
    }else{
      const tag=token.startsWith('**')?'strong':token.startsWith('~~')?'del':'em';
      const padding=tag==='strong'||tag==='del'?2:1;
      const formatted=document.createElement(tag);
      formatted.textContent=token.slice(padding,-padding);
      container.appendChild(formatted);
    }
    offset=match.index+token.length;
  }
  appendBioPlain(container,text.slice(offset));
}
function openBioEditorModal() {
  if(!state.user)return;
  els.modalTitle.textContent='Edit About Me';
  els.modalBody.innerHTML='<label class="modal-label" for="profileBioEditor">About Me</label><textarea id="profileBioEditor" class="modal-input profile-bio-input" maxlength="500" rows="7" placeholder="Tell people about yourself..."></textarea><small id="profileBioEditorCount" class="profile-bio-count"></small><div class="profile-bio-editor-preview"><small>LIVE PREVIEW</small><div id="profileBioEditorPreview" class="public-profile-bio"></div></div><div class="profile-bio-format-help"><span><code>**bold**</code></span><span><code>*italic*</code></span><span><code>~~strike~~</code></span><span>Paste HTTPS links</span></div><div id="modalError" class="error"></div><button id="saveProfileBio" class="primary-btn" type="button">Save About Me</button>';
  const input=$('profileBioEditor');
  const count=$('profileBioEditorCount');
  const preview=$('profileBioEditorPreview');
  input.value=String(state.user.bio||'').slice(0,500);
  const update=()=>{
    count.textContent=input.value.length+' / 500';
    preview.replaceChildren();
    if(input.value.trim())appendProfileBio(preview,input.value);
    else preview.textContent='Your About Me preview will appear here.';
  };
  input.addEventListener('input',update);
  update();
  const save=$('saveProfileBio');
  save.onclick=async()=>{
    const bio=input.value.trim();
    const error=$('modalError');
    error.textContent='';
    save.disabled=true;
    try{
      await db.ref('users/'+safe(state.user.key)).update({
        bio
      });
      state.user.bio=bio;
      localStorage.setItem('vusServersSession',JSON.stringify(state.user));
      await openUserProfile(state.user.key);
    }catch(saveError){
      console.error('[Sektor] Could not save About Me.',saveError);
      error.textContent='Could not save About Me. Check your connection and try again.';
    }finally{
      save.disabled=false;
    }
  };
  els.modal.hidden=false;
  input.focus();
}
async function openUserProfile(userKey,fallback={}) {
  if(!userKey)return;
  const isCurrentUser=String(userKey)===String(state.user?.key);
  const isFriend=Array.isArray(state.friends)&&state.friends.some(friend=>String(friend.key)===String(userKey));
  let profile={
    username:String(fallback.username||fallback.name||'Member'),
    id:'',
    avatar:typeof fallback.avatar==='string'?fallback.avatar:'',
    bio:typeof fallback.bio==='string'?fallback.bio:'',
    createdAt:0,
    friendCount:Object.keys(fallback.friends||{}).length,
    tagCount:Object.keys(fallback.serverTags||{}).length,
    profileCover:normalizeProfileCover(fallback.profileCover),
    ...profileCustomizationDefaults(fallback)
  };
  if(isCurrentUser)profile={...profile,...state.user};
  try{
    const snapshot=await db.ref('users/'+safe(userKey)).get();
    const user=snapshot.val();
    if(user&&typeof user==='object'){
      profile.username=typeof user.username==='string'?user.username:profile.username;
      profile.id=typeof user.id==='string'?user.id:'';
      profile.avatar=typeof user.avatar==='string'?user.avatar:profile.avatar;
      profile.bio=typeof user.bio==='string'?user.bio:profile.bio;
      profile.profileCover=normalizeProfileCover(user.profileCover);
      profile.createdAt=Number(user.createdAt||0);
      profile.friendCount=Object.keys(user.friends&&typeof user.friends==='object'?user.friends:{}).length;
      profile.tagCount=Object.keys(user.serverTags&&typeof user.serverTags==='object'?user.serverTags:{}).length;
      Object.assign(profile,profileCustomizationDefaults(user));
    }
  }catch(error){
    console.error('[Sektor] Could not load this profile.',error);
    els.modalTitle.textContent='Profile unavailable';
    els.modalBody.textContent='Could not load this profile. Check your connection and try again.';
    els.modal.hidden=false;
    return;
  }
  profile.username=String(profile.username||'Member').slice(0,32);
  profile.bio=String(profile.bio||'').slice(0,500);
  const bioLocked=profile.profilePrivate===true&&!isCurrentUser&&!isFriend;
  const publicDisplayName=profile.displayName||profile.username;
  els.modalTitle.textContent=publicDisplayName;
  const card=document.createElement('article');
  card.className='public-profile-card';
  card.dataset.profileLayout=['classic','compact','split'].includes(profile.profileLayout)?profile.profileLayout:'classic';
  const equipped=profile.equippedCosmetics||{};
  card.dataset.avatarRing=equipped.ring||'';
  card.dataset.profileEffect=equipped.effect||'';
  card.dataset.nameEffect=equipped.name||'';
  card.dataset.bannerEffect=equipped.banner||'';
  card.dataset.cardTheme=equipped.card||'';
  card.dataset.bioStyle=equipped.bio||'';
  card.dataset.profileEmote=equipped.emote||'';
  card.style.setProperty('--profile-accent',normalizeProfileHex(profile.accentColor,'#65e6ad'));
  card.style.setProperty('--profile-card-color',normalizeProfileHex(profile.cardColor,'#303642'));
  const cover=document.createElement('div');
  cover.className='profile-cover profile-cover-'+normalizeProfileCover(profile.profileCover);
  if(equipped.banner)cover.classList.add('cosmetic-banner-'+equipped.banner);
  if(profile.profileBanner) {
    cover.style.backgroundImage='linear-gradient(rgba(5,10,18,.12),rgba(5,10,18,.38)),url('+profile.profileBanner+')';
    cover.style.backgroundSize='cover';
    cover.style.backgroundPosition=normalizeProfileBannerPosition(profile.profileBannerPosition)+' 50%';
  }
  const coverMotif=document.createElement('span');
  coverMotif.className='profile-cover-motif';
  coverMotif.setAttribute('aria-hidden','true');
  coverMotif.textContent=profileCoverOptions.find(option=>option.id===normalizeProfileCover(profile.profileCover)).motif;
  cover.append(coverMotif);
  const heading=document.createElement('div');
  heading.className='public-profile-heading';
  heading.innerHTML=avatarMarkup({name:profile.username,avatar:serverInviteIconSource(profile.avatar)},'public-profile-avatar')+
    '<div class="public-profile-identity"><strong>'+esc(publicDisplayName)+'</strong>'+
    (publicDisplayName!==profile.username?' <small>@'+esc(profile.username)+'</small>':'')+
    (profile.pronouns?' <small>'+esc(profile.pronouns)+'</small>':'')+
    (profile.statusText?' <small class="public-profile-status">'+esc(profile.statusText)+'</small>':'')+
    (profile.id?' <small>Sektor ID '+esc(profile.id)+'</small>':'')+'</div>';
  const presenceStatus=String(fallback.status||'offline');
  const publicAvatar=heading.querySelector('.public-profile-avatar');
  if(publicAvatar){
    publicAvatar.classList.add('presence-'+presenceStatus);
    if(equipped.ring)publicAvatar.classList.add('cosmetic-ring-'+equipped.ring);
  }
  const publicName=heading.querySelector('.public-profile-identity strong');
  if(publicName&&equipped.name)publicName.classList.add('cosmetic-name-'+equipped.name);
  if(profile.profilePrivate){
    const privacyBadge=document.createElement('span');
    privacyBadge.className='public-profile-private-badge';
    privacyBadge.textContent='Friends-only';
    heading.append(privacyBadge);
  }
  if(profile.profileLink) {
    try {
      const profileUrl=new URL(profile.profileLink);
      if(['http:','https:'].includes(profileUrl.protocol)){
        const profileLink=document.createElement('a');
        profileLink.className='public-profile-link';
        profileLink.href=profileUrl.href;
        profileLink.target='_blank';
        profileLink.rel='noopener noreferrer';
        profileLink.textContent='Visit profile link';
        heading.append(profileLink);
      }
    }catch(error){}
  }
  const stats=document.createElement('section');
  stats.className='public-profile-stats';
  const statItems=[
    ['Friends',String(profile.friendCount||0)],
    ['Server tags',String(profile.tagCount||0)]
  ];
  if(profile.createdAt){
    const joined=new Date(profile.createdAt);
    if(!Number.isNaN(joined.getTime()))statItems.push(['Joined',joined.toLocaleDateString([],{month:'short',year:'numeric'})]);
  }
  statItems.forEach(([label,value])=>{
    const stat=document.createElement('div');
    stat.innerHTML='<strong>'+esc(value)+'</strong><small>'+esc(label)+'</small>';
    stats.append(stat);
  });
  const details=document.createElement('section');
  details.className='public-profile-details';
  const detailItems=[];
  if(profile.location)detailItems.push(['Location','📍 '+profile.location]);
  if(profile.timezone)detailItems.push(['Timezone','🕘 '+profile.timezone]);
  if(profile.interests)detailItems.push(['Interests','✦ '+profile.interests]);
  if(profile.birthday){
    const birthdayDate=new Date(profile.birthday+'T12:00:00');
    if(!Number.isNaN(birthdayDate.getTime()))detailItems.push(['Birthday','🎂 '+birthdayDate.toLocaleDateString([],{month:'long',day:'numeric'})]);
  }
  if(detailItems.length){
    detailItems.forEach(([label,value])=>{
      const item=document.createElement('div');
      item.className='public-profile-detail';
      const detailLabel=document.createElement('small');
      detailLabel.textContent=label;
      const detailValue=document.createElement('span');
      detailValue.textContent=value;
      item.append(detailLabel,detailValue);
      details.append(item);
    });
  }
  if(profile.featuredEmojis.length){
    const emojiRow=document.createElement('div');
    emojiRow.className='public-profile-featured';
    profile.featuredEmojis.forEach(emoji=>{
      const chip=document.createElement('span');
      chip.textContent=emoji;
      emojiRow.append(chip);
    });
    details.append(emojiRow);
  }
  if(profile.wishlist?.length){
    const wishlistSection=document.createElement('section');
    wishlistSection.className='public-profile-wishlist';
    const heading=document.createElement('h3');
    heading.textContent='Wishlist';
    wishlistSection.append(heading);
    const list=document.createElement('div');
    list.className='public-profile-wishlist-list';
    profile.wishlist.slice(0,12).forEach(item=>{
      const row=document.createElement('article');
      row.className='public-profile-wishlist-item';
      row.innerHTML='<strong>'+esc(item.name||'Wishlist item')+'</strong><small>'+esc(item.category||'Cosmetic')+' · '+Number(item.price||0)+' ◆</small>';
      if(!isCurrentUser){
        const gift=document.createElement('button');
        gift.type='button';
        gift.textContent='Gift';
        gift.onclick=()=>{
          const cart=loadShopCart();
          if(!cart.some(entry=>entry.id===item.id))saveShopCart([...cart,{...item,giftForKey:userKey,giftForName:profile.username}]);
          els.modalTitle.textContent='Added to your cart';
          els.modalBody.innerHTML='<p class="modal-copy">'+esc(profile.username)+' will receive <strong>'+esc(item.name||'this item')+'</strong> after checkout.</p><button id="openCartFromGift" class="primary-btn" type="button">Open Sektor Shop cart</button>';
          const open=$('openCartFromGift');
          if(open)open.onclick=()=>{els.modal.hidden=true;openSektorShop().then(()=>{const cartTab=[...document.querySelectorAll('.sektor-shop-tab')].find(tab=>tab.textContent==='Cart');cartTab?.click();});};
          els.modal.hidden=false;
        };
        row.append(gift);
      }
      list.append(row);
    });
    wishlistSection.append(list);
    card.append(wishlistSection);
  }
  const about=document.createElement('section');
  about.className='public-profile-about';
  if(equipped.bio)about.classList.add('cosmetic-bio-'+equipped.bio);
  const aboutHeading=document.createElement('h3');
  aboutHeading.textContent='About me';
  const bio=document.createElement('div');
  bio.className='public-profile-bio';
  if(bioLocked){
    bio.classList.add('public-profile-bio-locked');
    bio.textContent='Friends only — become friends to view the full About Me.';
  }else if(profile.bio)appendProfileBio(bio,profile.bio);
  else bio.textContent='Nothing here yet.';
  about.append(aboutHeading,bio);
  card.append(cover,heading);
  if(equipped.emote){
    const emote=document.createElement('span');
    emote.className='profile-emote cosmetic-emote-'+equipped.emote;
    emote.setAttribute('aria-hidden','true');
    emote.textContent={spark:'✦',ghost:'👻',fire:'🔥',cat:'🐾',dragon:'🐉'}[equipped.emote]||'✦';
    card.append(emote);
  }
  if(stats.childElementCount)card.appendChild(stats);
  if(details.childElementCount)card.appendChild(details);
  card.appendChild(about);
  const actions=document.createElement('div');
  actions.className='public-profile-actions';
  const shareProfile=document.createElement('button');
  shareProfile.type='button';
  shareProfile.className='modal-secondary';
  shareProfile.textContent='Share profile';
  shareProfile.onclick=async()=>{
    const url=new URL('./VUS-Servers.html',location.href);
    url.searchParams.set('profile',userKey);
    try{
      await copyTextToClipboard(url.href);
      shareProfile.textContent='Link copied';
      window.setTimeout(()=>{shareProfile.textContent='Share profile';},1400);
    }catch(error){shareProfile.textContent='Could not copy';}
  };
  actions.append(shareProfile);
  if(profile.id){
    const copyId=document.createElement('button');
    copyId.type='button';
    copyId.className='modal-secondary';
    copyId.textContent='Copy Sektor ID';
    copyId.onclick=async()=>{
      try{
        await copyTextToClipboard(profile.id);
        copyId.textContent='Copied';
        window.setTimeout(()=>{copyId.textContent='Copy Sektor ID';},1400);
      }catch(error){copyId.textContent='Could not copy';}
    };
    actions.append(copyId);
  }
  if(isCurrentUser){
    const editBio=document.createElement('button');
    editBio.type='button';
    editBio.className='modal-secondary';
    editBio.textContent='Edit About Me';
    editBio.onclick=openBioEditorModal;
    actions.append(editBio);
    const edit=document.createElement('button');
    edit.type='button';
    edit.className='primary-btn';
    edit.textContent='Edit your profile';
    edit.onclick=openProfileModal;
    actions.append(edit);
  }else{
    const addFriend=document.createElement('button');
    addFriend.type='button';
    addFriend.className='primary-btn';
    addFriend.textContent='Add friend';
    addFriend.onclick=async()=>{
      addFriend.disabled=true;
      try{
        await db.ref().update({
          ['users/'+safe(userKey)+'/friendRequestsIncoming/'+safe(state.user.key)]:{fromKey:state.user.key,fromUsername:state.user.username,fromAvatar:state.user.avatar||'',sentAt:firebase.database.ServerValue.TIMESTAMP},
          ['users/'+safe(state.user.key)+'/friendRequestsOutgoing/'+safe(userKey)]:{toUsername:profile.username,sentAt:firebase.database.ServerValue.TIMESTAMP}
        });
        addFriend.textContent='Request sent';
      }catch(error){
        addFriend.disabled=false;
        addFriend.textContent='Try again';
      }
    };
    actions.append(addFriend);
  }
  if(actions.childElementCount)card.appendChild(actions);
  els.modalBody.replaceChildren(card);
  els.modal.hidden=false;
}
function attachProfileTrigger(element,userKey,profile) {
  if(!element||!userKey)return;
  element.classList.add('profile-trigger');
  element.setAttribute('role','button');
  element.setAttribute('aria-label','View '+String(profile.name||profile.username||'Member')+' profile'+(profile.status?'. '+presenceStatusLabel(profile.status):''));
  element.tabIndex=0;
  const open=()=>openUserProfile(userKey,profile);
  element.addEventListener('click',open);
  element.addEventListener('keydown',event=>{
    if(event.key==='Enter'||event.key===' '){event.preventDefault();open();}
  });
}
async function logoutSektorAccount() {
  const logoutButton = document.getElementById('logoutFromProfile');
  if (logoutButton) logoutButton.disabled = true;
  window.clearInterval(friendRequestsRefreshTimer);
  friendRequestsRefreshTimer = 0;
  try {
    if (state.presenceRef) {
      try { await state.presenceRef.onDisconnect().cancel(); } catch (error) {}
      try { await state.presenceRef.remove(); } catch (error) { console.warn('[Sektor] Could not clear server presence during logout.', error); }
    }
    if (state.onlinePresenceRef) {
      try { await state.onlinePresenceRef.onDisconnect().cancel(); } catch (error) {}
      try { await state.onlinePresenceRef.remove(); } catch (error) { console.warn('[Sektor] Could not clear online presence during logout.', error); }
    }
    if (state.onlinePresenceListRef && state.onlinePresenceHandler) {
      state.onlinePresenceListRef.off('value', state.onlinePresenceHandler);
    }
    await clearSubscriptions();
  } catch (error) {
    console.warn('[Sektor] Session cleanup was incomplete during logout.', error);
  }
  localStorage.removeItem('vusServersSession');
  window.location.reload();
}
function openFriendModal() { els.modalTitle.textContent = 'Add a friend'; els.modalBody.innerHTML = '<label class="modal-label" for="friendSearch">Search by username</label><div class="friend-search-row"><input id="friendSearch" class="modal-input" maxlength="24" placeholder="username"><button id="friendSearchBtn" class="modal-secondary">Search</button></div><div id="friendResults" class="friend-results"></div><div id="modalError" class="error"></div>'; els.modal.hidden = false; const input = document.getElementById('friendSearch'); const search = async () => { const query = input.value.trim().toLowerCase(); const results = document.getElementById('friendResults'); const error = document.getElementById('modalError'); results.innerHTML = ''; error.textContent = ''; if (!query) { error.textContent = 'Enter a username.'; return; } const localMatches = Object.values(state.serverMembers || {}).filter(member => member.name.toLowerCase().includes(query) && member.key !== state.user.key); if (localMatches.length) renderFriendResults(localMatches.map(member => ({key:member.key,username:member.name})), results, error); else { try { const snap = await db.ref('usernameIndex/' + query).get(); if (!snap.exists()) throw new Error('No user found with that username.'); const key = snap.val(); const userSnap = await db.ref('users/' + key).get(); const user = userSnap.val(); if (!user) throw new Error('No user found with that username.'); renderFriendResults([{key,username:user.username}], results, error); } catch (searchError) { error.textContent = searchError.message || 'Could not search right now.'; } } }; document.getElementById('friendSearchBtn').onclick = search; input.onkeydown = event => { if (event.key === 'Enter') search(); }; input.focus(); }
function renderFriendResults(users, container, error) { users.forEach(user => { const row = document.createElement('div'); row.className = 'friend-result'; row.innerHTML = '<span>@' + esc(user.username) + '</span><button class="modal-secondary">Add</button>'; row.querySelector('button').onclick = async () => { try { await db.ref('users/' + user.key + '/friendRequestsIncoming/' + state.user.key).set({fromUsername:state.user.username,sentAt:firebase.database.ServerValue.TIMESTAMP}); row.querySelector('button').textContent = 'Sent'; row.querySelector('button').disabled = true; } catch (requestError) { error.textContent = 'Could not send the friend request.'; } }; container.appendChild(row); }); }
function openFriendModal() {
  els.modalTitle.textContent = 'Add a friend';
  els.modalBody.innerHTML = '<label class="modal-label" for="friendSearch">Search by username</label><div class="friend-search-row"><input id="friendSearch" class="modal-input" maxlength="24" placeholder="username"><button id="friendSearchBtn" class="modal-secondary">Search</button></div><div id="friendResults" class="friend-results"></div><div id="modalError" class="error"></div>';
  els.modal.hidden = false;
  const input = document.getElementById('friendSearch'); const results = document.getElementById('friendResults'); const error = document.getElementById('modalError');
  const search = async () => {
    const query = input.value.trim().toLowerCase(); results.innerHTML = ''; error.textContent = ''; if (!query) { error.textContent = 'Enter a username.'; return; }
    try {
      const keySnap = await db.ref('usernameIndex/' + query).get(); if (!keySnap.exists()) throw new Error('No user found with that username.');
      const key = keySnap.val(); if (key === state.user.key) throw new Error('That is your own account.');
      const userSnap = await db.ref('users/' + key).get(); const user = userSnap.val(); if (!user) throw new Error('No user found with that username.');
      const row = document.createElement('div'); row.className = 'friend-result'; row.innerHTML = '<span>@' + esc(user.username) + '</span><button class="modal-secondary">Send request</button>'; const button = row.querySelector('button');
      button.onclick = async () => { button.disabled = true; try { const updates = {}; updates['users/' + key + '/friendRequestsIncoming/' + state.user.key] = {fromKey:state.user.key,fromUsername:state.user.username,fromAvatar:state.user.avatar || '',sentAt:firebase.database.ServerValue.TIMESTAMP}; updates['users/' + state.user.key + '/friendRequestsOutgoing/' + key] = {toUsername:user.username,sentAt:firebase.database.ServerValue.TIMESTAMP}; await db.ref().update(updates); button.textContent = 'Sent'; } catch (sendError) { button.disabled = false; error.textContent = 'Could not send the friend request.'; } };
      results.appendChild(row);
    } catch (searchError) { error.textContent = searchError.message || 'Could not search right now.'; }
  };
  document.getElementById('friendSearchBtn').onclick = search; input.onkeydown = event => { if (event.key === 'Enter') search(); }; input.focus();
}
function serverInviteCode(text) {
  const match = String(text || '').trim().match(/^\/code:\s*([A-Za-z0-9_-]{4,20})\s*$/);
  return match ? match[1].toUpperCase() : null;
}
const serverInviteLookups = new Map();
function resolveServerInvite(code) {
  if (!serverInviteLookups.has(code)) {
    serverInviteLookups.set(code, (async () => {
      try {
        const snapshot = await db.ref('serverMeta/' + safe(code)).get();
        if (snapshot.exists()) return {code,...snapshot.val()};
      } catch (error) {
        console.error('[Sektor] Could not load a server invite.', error);
      }
      return localServers().find(server => String(server.code).toUpperCase() === code) || null;
    })());
  }
  return serverInviteLookups.get(code);
}
function serverInviteIconSource(icon) {
  if (typeof icon !== 'string') return '';
  if (/^https:\/\/[^<>"']+$/i.test(icon) ||
      /^data:image\/(?:png|jpe?g|webp|gif|avif);base64,[a-z0-9+/=]+$/i.test(icon)) return icon;
  return '';
}
function serverInviteMarkup(server) {
  const accent = /^#[0-9a-f]{6}$/i.test(server.accent || '') ? server.accent : '#5865f2';
  const initials = String(server.name || 'Server').trim().split(/[\s_-]+/).filter(Boolean).slice(0,2).map(part => Array.from(part)[0] || '').join('').toUpperCase() || 'S';
  const card = document.createElement('section');
  card.className = 'server-invite-card';
  card.style.setProperty('--invite-accent', accent);
  const banner = document.createElement('div');
  banner.className = 'server-invite-banner';
  const body = document.createElement('div');
  body.className = 'server-invite-body';
  const icon = document.createElement('div');
  icon.className = 'server-invite-icon';
  const iconSource = serverInviteIconSource(server.icon);
  if (iconSource) {
    const image = document.createElement('img');
    image.src = iconSource;
    image.alt = '';
    image.onerror = () => { icon.textContent = initials; };
    icon.appendChild(image);
  } else icon.textContent = initials;
  const name = document.createElement('strong');
  name.className = 'server-invite-name';
  name.textContent = server.name || 'Sektor server';
  const join = document.createElement('button');
  join.type = 'button';
  join.className = 'server-invite-join';
  join.textContent = 'Join';
  join.onclick = () => {
    const existing = state.servers.find(item => String(item.code).toUpperCase() === String(server.code).toUpperCase());
    if (existing) selectServer(existing.code);
    else openJoinServerModal(server.code);
  };
  body.append(icon, name, join);
  card.append(banner, body);
  return card;
}
async function hydrateServerInvite(card, code) {
  const server = await resolveServerInvite(code);
  if (!card.isConnected) return;
  if (server) card.replaceWith(serverInviteMarkup(server));
  else card.textContent = 'Server invite unavailable.';
}
function channels() { return Object.entries((state.server && state.server.channels) || {}).filter(([, channel]) => channel && typeof channel === 'object').map(([id, channel]) => ({id,...channel, type:isGamesChannel(channel)?'games':channel.type, topic:String(channel.topic || '').replace(/^\[games\]\s*/, '')})); }
function canPostInChannel(channel, attachments = {}) {
  if (!state.server || !state.user || !channel || channel.type === 'announcement' || channel.type === 'notifications') return false;
  if(state.server.freezeMode===true&&!isServerOwner()&&!isGlobalOwner()&&!hasServerPermission('manageMessages')) return false;
  if (channel.type === 'ranked' && !isServerOwner()&&!isGlobalOwner()) {
    const rank=rankForMember(state.user.key,state.user.username);
    if(!rank) return false;
    const requiredRank=String(channel.requiredRankName||channel.requiredRank||'').trim();
    if(requiredRank&&String(rank.name||'').trim().toLowerCase()!==requiredRank.toLowerCase()) return false;
  }
  if (channel.type === 'media') {
    return !String(attachments.text || '').trim() && !!(attachments.image || attachments.audio || attachments.fileType?.startsWith('image/') || isSupportedVideo(attachments.fileType, attachments.fileName));
  }
  return true;
}
function isSupportedVideo(type, name = '') {
  return /^video\/(mp4|webm|ogg)$/i.test(type || '') || /\.(mp4|webm|ogv)$/i.test(name || '');
}
let notificationRefreshTimer = 0;
let notificationRefreshToken = 0;
let notificationRefreshContext = '';
const notificationFeedCache = new Map();
function notificationFeedsFor(server = state.server) {
  const feeds = server && server.notificationFeeds;
  const entries = Array.isArray(feeds) ? feeds : Object.entries(feeds || {}).map(([id,feed]) => ({...feed,id:feed?.id || id}));
  return entries.filter(feed => feed && typeof feed.url === 'string')
    .map(feed => ({...feed,url:normalizeNotificationFeedUrl(feed.url)}))
    .filter(feed => feed.url);
}
function normalizeNotificationFeedUrl(value) {
  try {
    const url = new URL(String(value || '').trim());
    const host = url.hostname.toLowerCase();
    if (!['http:','https:'].includes(url.protocol) || url.username || url.password) return null;
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return null;
    if (/^(127\.|10\.|192\.168\.|169\.254\.)/.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host)) return null;
    return url.href;
  } catch (error) {
    return null;
  }
}
function decodeFeedPayload(contents) {
  const value = String(contents || '');
  if (!value.startsWith('data:')) return value;
  const comma = value.indexOf(',');
  if (comma < 0) return '';
  const metadata = value.slice(0,comma);
  const payload = value.slice(comma + 1);
  if (/;base64/i.test(metadata)) {
    const binary = atob(payload);
    return new TextDecoder().decode(Uint8Array.from(binary, character => character.charCodeAt(0)));
  }
  return decodeURIComponent(payload);
}
function plainFeedText(value) {
  return new DOMParser().parseFromString(String(value || ''),'text/html').body.textContent.trim().replace(/\s+/g,' ').slice(0,320);
}
async function fetchNotificationFeed(feed, force = false) {
  const cached = notificationFeedCache.get(feed.url);
  if (!force && cached && Date.now() - cached.fetchedAt < 300_000) return cached;
  const proxyUrl = new URL('https://api.allorigins.win/get');
  proxyUrl.searchParams.set('url',feed.url);
  proxyUrl.searchParams.set('disableCache','true');
  const response = await fetch(proxyUrl.href);
  if (!response.ok) throw new Error('Feed proxy returned ' + response.status + '.');
  const payload = await response.json();
  const xmlText = decodeFeedPayload(payload.contents);
  if (!xmlText) throw new Error('Feed returned no content.');
  const xml = new DOMParser().parseFromString(xmlText,'application/xml');
  if (xml.querySelector('parsererror')) throw new Error('Feed XML could not be parsed.');
  const entries = [...xml.getElementsByTagName('item'),...xml.getElementsByTagName('entry')].slice(0,12);
  const items = entries.map(entry => {
    const title = entry.getElementsByTagName('title')[0]?.textContent?.trim() || 'Untitled update';
    const linkNode = entry.getElementsByTagName('link')[0];
    const linkValue = linkNode?.getAttribute('href') || linkNode?.textContent?.trim() || '';
    let link = '';
    try {
      const target = new URL(linkValue,feed.url);
      if (['http:','https:'].includes(target.protocol)) link = target.href;
    } catch (error) {}
    const descriptionNode = entry.getElementsByTagName('description')[0] || entry.getElementsByTagName('summary')[0] || entry.getElementsByTagName('content:encoded')[0] || entry.getElementsByTagName('content')[0];
    const dateNode = entry.getElementsByTagName('pubDate')[0] || entry.getElementsByTagName('updated')[0] || entry.getElementsByTagName('published')[0];
    return {title:title.slice(0,240),link,description:plainFeedText(descriptionNode?.textContent),date:dateNode?.textContent?.trim() || ''};
  }).filter(item => item.title);
  const result = {fetchedAt:Date.now(),items};
  notificationFeedCache.set(feed.url,result);
  return result;
}
function renderNotificationFeedSources() {
  const container = document.getElementById('notificationFeedSources');
  if (!container || !state.server) return;
  container.replaceChildren();
  if (!isServerOwner()&&!isGlobalOwner()) return;
  notificationFeedsFor(state.server).forEach(feed => {
    const row = document.createElement('div');
    row.className = 'notification-feed-source';
    const name = document.createElement('span');
    name.textContent = feed.name || new URL(feed.url).hostname;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = 'Remove';
    remove.addEventListener('click', () => removeNotificationFeed(feed));
    row.append(name, remove);
    container.appendChild(row);
  });
}
function renderNotificationFeedItems(feedResults) {
  const container = document.getElementById('notificationFeedItems');
  container.replaceChildren();
  const entries = feedResults.flatMap(({feed,items}) => items.map(item => ({...item,feedName:feed.name || new URL(feed.url).hostname})))
    .sort((left,right) => (Date.parse(right.date) || 0) - (Date.parse(left.date) || 0));
  if (!entries.length) {
    const empty = document.createElement('p');
    empty.className = 'notification-feed-empty';
    empty.textContent = 'No updates found in these feeds yet.';
    container.appendChild(empty);
    return;
  }
  entries.forEach(item => {
    const card = document.createElement('article');
    card.className = 'notification-feed-item';
    const source = document.createElement('small');
    source.textContent = item.feedName + (item.date ? ' · ' + (Date.parse(item.date) ? new Date(item.date).toLocaleString() : item.date) : '');
    const title = item.link ? document.createElement('a') : document.createElement('strong');
    title.textContent = item.title;
    if (item.link) {
      title.href = item.link;
      title.target = '_blank';
      title.rel = 'noopener noreferrer';
    }
    const description = document.createElement('p');
    description.textContent = item.description;
    card.append(source,title);
    if (item.description) card.appendChild(description);
    container.appendChild(card);
  });
}
async function refreshNotificationChannel(force = false) {
  const server = state.server;
  const channel = channels().find(item => item.id === state.channel);
  const status = document.getElementById('notificationStatus');
  const refreshButton = document.getElementById('notificationRefresh');
  if (!server || channel?.type !== 'notifications' || !status) return;
  const token = ++notificationRefreshToken;
  const feeds = notificationFeedsFor(server);
  renderNotificationFeedSources();
  if (!feeds.length) {
    status.textContent = isServerOwner() ? 'Add an RSS or Atom feed to start receiving updates.' : 'This channel has no feeds yet.';
    renderNotificationFeedItems([]);
    return;
  }
  if (refreshButton) refreshButton.disabled = true;
  status.textContent = 'Checking ' + feeds.length + (feeds.length === 1 ? ' feed…' : ' feeds…');
  const outcomes = await Promise.all(feeds.map(async feed => {
    try { return {feed,...await fetchNotificationFeed(feed,force)}; }
    catch (error) { return {feed,error}; }
  }));
  if (token !== notificationRefreshToken || !state.server || state.server.code !== server.code || state.channel !== channel.id) return;
  const successful = outcomes.filter(result => !result.error);
  const failed = outcomes.filter(result => result.error);
  renderNotificationFeedItems(successful);
  status.textContent = successful.length + ' feed' + (successful.length === 1 ? '' : 's') + ' checked' + (failed.length ? ' · ' + failed.length + ' unavailable' : '') + ' · refreshed just now';
  if (refreshButton) refreshButton.disabled = false;
}
function startNotificationRefresh() {
  const context = state.server ? state.server.code + ':' + state.channel : '';
  if (notificationRefreshTimer && notificationRefreshContext === context) return;
  stopNotificationRefresh();
  notificationRefreshContext = context;
  refreshNotificationChannel();
  notificationRefreshTimer = window.setInterval(() => refreshNotificationChannel(),300_000);
}
function stopNotificationRefresh() {
  window.clearInterval(notificationRefreshTimer);
  notificationRefreshTimer = 0;
  notificationRefreshContext = '';
  notificationRefreshToken += 1;
}
async function addNotificationFeed(event) {
  event.preventDefault();
  if (!state.server || !isServerOwner()) return;
  const input = document.getElementById('notificationFeedUrl');
  const nameInput = document.getElementById('notificationFeedName');
  const status = document.getElementById('notificationStatus');
  const url = normalizeNotificationFeedUrl(input.value);
  if (!url) {
    status.textContent = 'Enter a valid public HTTP or HTTPS feed URL.';
    input.focus();
    return;
  }
  if (notificationFeedsFor(state.server).some(feed => feed.url === url)) {
    status.textContent = 'That feed is already connected.';
    return;
  }
  const feed = {id:'feed-' + Date.now().toString(36),url,name:nameInput.value.trim().slice(0,48)};
  try {
    if (state.server.localOnly) {
      state.server.notificationFeeds = [...notificationFeedsFor(state.server),feed];
      saveLocalServers(localServers().map(item => item.code === state.server.code ? state.server : item));
    } else {
      await db.ref('serverMeta/' + state.server.code + '/notificationFeeds/' + feed.id).set(feed);
      state.server.notificationFeeds = {...(state.server.notificationFeeds || {}),[feed.id]:feed};
    }
    input.value = '';
    nameInput.value = '';
    renderNotificationFeedSources();
    await refreshNotificationChannel(true);
  } catch (error) {
    status.textContent = 'Could not add that feed. Check the URL and try again.';
  }
}
async function removeNotificationFeed(feed) {
  if (!state.server || !isServerOwner()) return;
  try {
    if (state.server.localOnly) {
      state.server.notificationFeeds = notificationFeedsFor(state.server).filter(item => item.id !== feed.id);
      saveLocalServers(localServers().map(item => item.code === state.server.code ? state.server : item));
    } else {
      await db.ref('serverMeta/' + state.server.code + '/notificationFeeds/' + safe(feed.id)).remove();
      delete state.server.notificationFeeds[feed.id];
    }
    renderNotificationFeedSources();
    await refreshNotificationChannel(true);
  } catch (error) {
    const status = document.getElementById('notificationStatus');
    if (status) status.textContent = 'Could not remove that feed.';
  }
}
function serverAnnouncements(server = state.server) {
  if (!server) return [];
  const saved = server.announcements;
  const entries = Array.isArray(saved)
    ? saved.map((item, index) => ({item, key:String(item && item.id || 'index:' + index), source:'list', index}))
    : Object.entries(saved || {}).map(([key, item]) => ({item, key, source:'list'}));
  if (server.announcement && typeof server.announcement === 'object') {
    entries.push({item:server.announcement,key:'legacy',source:'legacy'});
  }
  return entries
    .filter(({item}) => item && typeof item === 'object' && typeof item.text === 'string')
    .map(({item,key,source,index}) => ({...item,announcementKey:key,announcementSource:source,announcementIndex:index}))
    .sort((left, right) => (Number(left.ts) || 0) - (Number(right.ts) || 0));
}
function latestAnnouncement(server = state.server) {
  const entries = serverAnnouncements(server);
  return entries[entries.length - 1] || null;
}
function normalizeServerTag(value) {
  const tag = typeof value === 'string' ? {name:value} : value;
  if (!tag || typeof tag !== 'object') return null;
  const name = String(tag.name || '').trim().replace(/\s+/g, ' ').slice(0, 24);
  if (!name) return null;
  const validColor = color => typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color);
  const styles = ['soft','gradient','outline','glow'];
  const shapes = ['square','rounded','pill'];
  const usernameStyles = ['solid','gradient','rgb'];
  const imageShapes = ['circle','rounded','square'];
  const image = typeof tag.image === 'string' && tag.image.length <= 20_000 && /^data:image\/(?:png|jpeg|webp);base64,[a-z0-9+/=]+$/i.test(tag.image) ? tag.image : '';
  return {
    name,
    emoji:Array.from(String(tag.emoji || '')).slice(0, 8).join(''),
    style:styles.includes(tag.style) ? tag.style : 'soft',
    shape:shapes.includes(tag.shape) ? tag.shape : 'rounded',
    image,
    imageShape:imageShapes.includes(tag.imageShape) ? tag.imageShape : 'rounded',
    usernameStyle:usernameStyles.includes(tag.usernameStyle) ? tag.usernameStyle : 'solid',
    textColor:validColor(tag.textColor) ? tag.textColor : '#a8e9c5',
    backgroundColor:validColor(tag.backgroundColor) ? tag.backgroundColor : '#173b2a',
    borderColor:validColor(tag.borderColor) ? tag.borderColor : '#65e6ad',
    usernameColorA:validColor(tag.usernameColorA) ? tag.usernameColorA : '#a8e9c5',
    usernameColorB:validColor(tag.usernameColorB) ? tag.usernameColorB : '#65e6ad'
  };
}
async function claimServerTag(announcement, button) {
  const server = state.server;
  const tagConfig = normalizeServerTag(announcement && announcement.tag);
  if (!server || !state.user || !tagConfig || !button) return;
  button.disabled = true;
  const serverKey = safe(server.code);
  const tag = {...tagConfig,serverCode:String(server.code),serverName:String(server.name || 'Server'),claimedAt:Date.now()};
  try {
    await db.ref('users/' + state.user.key + '/serverTags/' + serverKey).set(tag);
    state.user.serverTags = {...(state.user.serverTags || {}),[serverKey]:tag};
    localStorage.setItem('vusServersSession', JSON.stringify(state.user));
    [...els.messages.querySelectorAll('.message')].forEach(item => {
      const message = messageCache[item.dataset.messageId];
      if (!message || String(message.key) !== String(state.user.key)) return;
      message.serverTags = {...(message.serverTags || {}),[serverKey]:tag};
      renderMessage(message);
    });
    document.querySelectorAll('.server-tag-claim-button').forEach(claimButton => {
      const alreadyClaimed = JSON.stringify(normalizeServerTag(state.user.serverTags[serverKey])) === claimButton.dataset.tagConfig;
      claimButton.disabled = alreadyClaimed;
      claimButton.textContent = alreadyClaimed ? 'Claimed' : 'Replace tag';
      claimButton.setAttribute('aria-pressed', String(alreadyClaimed));
    });
  } catch (error) {
    button.disabled = false;
    button.textContent = 'Try again';
    console.error('[Sektor] Could not claim the server tag.', error);
  }
}
function hiddenMessagesStorageKey(server = state.server, channelId = state.channel) {
  return server && state.user
    ? 'vusHiddenMessages_' + safe(state.user.key) + '_' + safe(server.code) + '_' + safe(channelId)
    : '';
}
function loadHiddenMessageIds(server = state.server, channelId = state.channel) {
  const key = hiddenMessagesStorageKey(server, channelId);
  if (!key) return [];
  try {
    const saved = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(saved) ? saved.filter(id => typeof id === 'string') : [];
  } catch (error) {
    console.error('[Sektor] Could not load hidden messages.', error);
    return [];
  }
}
function channelReadStorageKey(server = state.server) { return server && state.user ? 'vusChannelRead_' + safe(state.user.key) + '_' + safe(server.code) : ''; }
function loadChannelReadState(server) {
  const key = channelReadStorageKey(server);
  try {
    const saved = key ? JSON.parse(localStorage.getItem(key) || '{}') : {};
    return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
  } catch (error) {
    console.error('[Sektor] Could not load channel read state.', error);
    return {};
  }
}
function saveChannelReadState() {
  const key = channelReadStorageKey();
  if (key) localStorage.setItem(key, JSON.stringify(channelReadAt));
}
function markChannelRead(channelId, readAt = Date.now()) {
  channelReadAt[channelId] = Math.max(Number(channelReadAt[channelId]) || 0, Date.now(), Number(readAt) || 0);
  unreadChannels[channelId] = false;
  saveChannelReadState();
  updateChannelUnreadDot(channelId);
  updateUnreadChannelCount();
}
function markAllChannelsRead() {
  if (!state.server) return;
  const readAt=Date.now();
  channels().forEach(channel=>{
    channelReadAt[channel.id]=Math.max(Number(channelReadAt[channel.id])||0,readAt);
    unreadChannels[channel.id]=false;
    updateChannelUnreadDot(channel.id);
  });
  saveChannelReadState();
  updateUnreadChannelCount();
}
function updateUnreadChannelCount() {
  if(!els.unreadChannelCount||!els.markAllReadBtn)return;
  const count=channels().filter(channel=>unreadChannels[channel.id]).length;
  els.unreadChannelCount.textContent=count?count+' unread':'';
  els.unreadChannelCount.hidden=count===0;
  els.markAllReadBtn.disabled=count===0;
}
function updateChannelUnreadDot(channelId) {
  const unread = !!unreadChannels[channelId];
  [...els.textChannels.querySelectorAll('.channel-button'), ...els.voiceChannels.querySelectorAll('.channel-button')]
    .filter(button => button.dataset.channelId === channelId)
    .forEach(button => {
      const dot = button.querySelector('.channel-unread');
      if (dot) dot.hidden = !unread;
      button.classList.toggle('has-unread', unread);
    });
}
function setChannelUnread(channelId, unread) {
  unreadChannels[channelId] = unread;
  updateChannelUnreadDot(channelId);
  updateUnreadChannelCount();
}
function refreshLocalChannelUnread(channel) {
  if (!state.server || !state.server.localOnly) return;
  const key = 'vusMessages_' + state.server.code + '_' + safe(channel.id);
  const messages = JSON.parse(localStorage.getItem(key) || '[]');
  const lastRead = Number(channelReadAt[channel.id]) || 0;
  const unread = messages.some(message => message && message.key !== state.user.key && Number(message.ts) > lastRead);
  setChannelUnread(channel.id, unread);
}
function syncUnreadChannelWatchers(textChannels) {
  if (!state.server || state.server.localOnly) {
    textChannels.forEach(refreshLocalChannelUnread);
    return;
  }
  const serverCode = state.server.code;
  const channelIds = new Set(textChannels.map(channel => channel.id));
  unreadChannelWatchers.forEach((watcher, channelId) => {
    if (watcher.serverCode !== serverCode || !channelIds.has(channelId)) {
      watcher.ref.off('child_added', watcher.handler);
      unreadChannelWatchers.delete(channelId);
    }
  });
  textChannels.forEach(channel => {
    if (unreadChannelWatchers.has(channel.id)) return;
    const ref = db.ref('serverMessages/' + serverCode + '/' + safe(channel.id)).limitToLast(100);
    const handler = snap => {
      if (!snap.exists() || !snap.val() || state.activeView !== 'server' || !state.server || state.server.code !== serverCode) return;
      const message = snap.val();
      if (state.channel === channel.id || message.key === state.user.key) return;
      if (Number(message.ts) > (Number(channelReadAt[channel.id]) || 0)) setChannelUnread(channel.id, true);
    };
    unreadChannelWatchers.set(channel.id, {serverCode,ref,handler});
    ref.on('child_added', handler);
  });
}
function isGamesChannel(channel) { return !!channel && (channel.type === 'games' || channel.game === true || /^\[games\]\s*/i.test(String(channel.topic || ''))); }
function rankForMember(memberKey, memberName) {
  if (!state.server) return null;
  if (isGlobalOwner()&&memberKey===state.user.key) return {name:'Global Owner',color:'#ffd66b',permissions:{manageChannels:true,manageAnnouncements:true,manageMessages:true,manageRanks:true,manageServer:true,global:true}};
  if (state.server.ownerKey === memberKey||state.server.ownerAccountKey===memberKey) return {name:'Owner', color:'#e8b768', permissions:{manageChannels:true,manageAnnouncements:true,manageMessages:true,manageRanks:true,manageServer:true}};
  const rank = state.server.ranks && state.server.ranks[memberKey];
  if (rank) return typeof rank === 'string' ? {name:rank, color:'#9aa5b4', permissions:{}} : rank;
  return null;
}
async function purchaseServerBoost(method) {
  if(!state.server?.boost?.enabled||!state.user) throw new Error('Server Boost is not available.');
  const boost=state.server.boost;
  const already=state.server.ranks?.[state.user.key];
  if(already&&String(already.name||'').trim().toLowerCase()===String(boost.rankName||'Booster').trim().toLowerCase()) return 'already';
  if(method==='credits') {
    if(Number(state.user.shopCredits||0)<100) throw new Error('You need 100 Shop Currency.');
  } else if(method==='sektorium') {
    if(state.server.localOnly) {
      const response=await fetch('/api/nexus/boost-purchase',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:state.user.username})});
      const result=await response.json().catch(()=>({}));
      if(!response.ok) throw new Error(result.error||'Could not purchase Server Boost.');
    } else {
      const result=await db.ref('nexus/sharedWorld/users').transaction(current=>{
        if(Array.isArray(current)){
          const index=current.findIndex(user=>String(user?.username||'').toLowerCase()===String(state.user.username||'').toLowerCase());
          if(index<0||Number(current[index]?.balance||0)<10000) return;
          current[index]={...current[index],balance:Number(current[index].balance||0)-10000};
          return current;
        }
        if(current&&typeof current==='object'){
          for(const [key,user] of Object.entries(current)){
            if(String(user?.username||'').toLowerCase()===String(state.user.username||'').toLowerCase()) {
              if(Number(user?.balance||0)<10000) return;
              current[key]={...user,balance:Number(user.balance||0)-10000};
              return current;
            }
          }
        }
        return;
      });
      if(!result.committed) throw new Error('You need 10,000 Sektorium.');
    }
  } else throw new Error('Choose a valid payment method.');

  const rank={
    name:String(boost.rankName||'Booster').trim().slice(0,100)||'Booster',
    color:/^#[0-9a-f]{6}$/i.test(boost.rankColor||'')?boost.rankColor:'#65e6ad',
    boostEmoji:String(boost.emoji||'').trim().slice(0,16),
    permissions:{manage:false,announce:false}
  };
  if(method==='credits') {
    throw new Error('Server Boost purchases require a secure server endpoint.');
  }
  const boostedServers={...(state.user.boostedServers||{}),[safe(state.server.code)]:{serverName:state.server.name,boostedAt:Date.now(),emoji:rank.boostEmoji}};
  const serverEmojis={...(state.user.serverEmojis||{}),[safe(state.server.code)]:rank.boostEmoji};
  await db.ref('users/'+safe(state.user.key)).update({boostedServers,serverEmojis});
  state.user.boostedServers=boostedServers;
  state.user.serverEmojis=serverEmojis;
  if(state.server.localOnly){
    state.server.ranks=state.server.ranks||{};
    state.server.ranks[state.user.key]=rank;
    state.server.boostSubscribers=state.server.boostSubscribers||{};
    state.server.boostSubscribers[state.user.key]={rankName:rank.name,emoji:rank.boostEmoji,method,boostedAt:Date.now()};
    saveLocalServers(localServers().map(server=>server.code===state.server.code?state.server:server));
  }else{
    await db.ref('serverMeta/'+state.server.code+'/ranks/'+state.user.key).set(rank);
    await db.ref('serverMeta/'+state.server.code+'/boostSubscribers/'+state.user.key).set({rankName:rank.name,emoji:rank.boostEmoji,method,boostedAt:Date.now()});
  }
  persistShopSession();
  renderServer();
  return 'purchased';
}
function renderRankChoicePanel(channel) {
  const panel=els.rankChoicePanel;
  if(!panel)return;
  panel.replaceChildren();
  panel.hidden=channel?.type!=='ranked';
  if(panel.hidden||!state.server||!state.user)return;
  const rank=rankForMember(state.user.key,state.user.username);
  const heading=document.createElement('strong');
  heading.textContent='Ranked chat access';
  const description=document.createElement('span');
  description.className='rank-choice-description';
  const requiredRank=String(channel.requiredRankName||channel.requiredRank||'').trim();
  description.textContent=rank
    ? 'Your active rank: '+rank.name+(requiredRank?' · Required: '+requiredRank:' · Any assigned server rank unlocks this channel.')
    : 'No server rank assigned.'+(requiredRank?' Required rank: '+requiredRank:'');
  panel.append(heading,description);
  if(rank?.boostEmoji){
    const emoji=document.createElement('span');
    emoji.className='server-boost-panel-emoji';
    emoji.textContent=rank.boostEmoji;
    panel.append(emoji);
  }
}
function renderServerBoostPanel() {
  const panel=els.serverBoostPanel;
  if(!panel)return;
  panel.replaceChildren();
  const boost=state.server?.boost||{};
  if(!state.server||!state.user||!boost.enabled||isServerOwner()||isGlobalOwner()){
    panel.hidden=true;
    return;
  }
  panel.hidden=false;
  const card=document.createElement('div');
  card.className='server-boost-offer';
  card.innerHTML='<div><strong>'+esc(boost.title||'Server Boost')+'</strong><small>'+esc(boost.description||'Unlock this server rank and supporter perks.')+'</small></div>';
  if(boost.emoji)card.insertAdjacentHTML('beforeend','<span class="server-boost-offer-emoji">'+esc(boost.emoji)+'</span>');
  const status=document.createElement('small');
  status.className='server-boost-status';
  const actions=document.createElement('div');
  actions.className='server-boost-actions';
  const already=!!(state.server.ranks?.[state.user.key]?.name&&String(state.server.ranks[state.user.key].name).toLowerCase()===String(boost.rankName||'Booster').toLowerCase());
  const creditButton=document.createElement('button');
  creditButton.type='button';
  creditButton.className='server-boost-button';
  creditButton.textContent=already?'Already boosted':'Boost · 100 ◆';
  creditButton.disabled=already;
  creditButton.onclick=async()=>{creditButton.disabled=true;try{await purchaseServerBoost('credits');status.textContent='Server Boost unlocked.';}catch(error){creditButton.disabled=false;status.textContent=error.message||'Could not purchase Server Boost.';}};
  const sekoriumButton=document.createElement('button');
  sekoriumButton.type='button';
  sekoriumButton.className='server-boost-button secondary';
  sekoriumButton.textContent=already?'Boosted':'Boost · 10,000 Sektorium';
  sekoriumButton.disabled=already;
  sekoriumButton.onclick=async()=>{sektoriumButton.disabled=true;try{await purchaseServerBoost('sektorium');status.textContent='Server Boost unlocked.';}catch(error){sektoriumButton.disabled=false;status.textContent=error.message||'Could not purchase Server Boost.';}};
  actions.append(creditButton,sektoriumButton);
  card.append(actions,status);
  panel.append(card);
}
async function copyTextToClipboard(text) {
  if(navigator.clipboard?.writeText&&window.isSecureContext){
    await navigator.clipboard.writeText(text);
    return;
  }
  const input=document.createElement('textarea');
  input.value=text;
  input.setAttribute('readonly','');
  input.style.position='fixed';input.style.left='-9999px';input.style.top='0';
  document.body.appendChild(input);
  let copied=false;
  try{input.select();copied=document.execCommand('copy');}
  finally{input.remove();}
  if(!copied)throw new Error('Clipboard access is unavailable.');
}
async function copyServerInvite() {
  const server=state.server;
  if(!server||state.activeView!=='server'||server.localOnly)return;
  const inviteUrl=new URL('./VUS-Servers.html',location.href);
  inviteUrl.searchParams.set('join',server.code);
  try{
    await copyTextToClipboard(inviteUrl.href);
    if(state.server?.code===server.code)els.copyInviteStatus.textContent='Invite link copied';
  }catch(error){
    console.error('[Sektor] Could not copy the server invite link.',error);
    if(state.server?.code===server.code)els.copyInviteStatus.textContent='Copy failed · code: '+server.code;
  }
}
function renderServer() {
  if (state.activeView==='friends') {els.copyServerInvite.hidden=true;renderRankChoicePanel(null);renderServerPoll();return;}
  if (state.dmFriend) closePrivateDm();
  if (!state.server) {els.createPollButton.hidden=true;renderServerPoll();renderRankChoicePanel(null);return clearServer();}
  els.appView.classList.remove('no-server');
  renderServerBoostPanel();
  renderServerPoll();
  els.serverName.textContent = state.server.name;
  if(els.serverHeaderIcon){
    els.serverHeaderIcon.replaceChildren();
    if(state.server.icon){
      const icon=document.createElement('img');
      icon.src=state.server.icon;
      icon.alt='';
      icon.onerror=()=>{els.serverHeaderIcon.textContent=(state.server.name||'S').slice(0,2).toUpperCase();};
      els.serverHeaderIcon.append(icon);
    }else{
      els.serverHeaderIcon.textContent=(state.server.name||'S').slice(0,2).toUpperCase();
    }
  }
  const purposeLabel=String(state.server.purpose||'community').replace(/(^|-)([a-z])/g,(match,prefix,letter)=>prefix==='-'?' '+letter.toUpperCase():letter.toUpperCase());
  els.serverCode.textContent = purposeLabel;
  els.copyServerInvite.hidden=!!state.server.localOnly;
  els.copyInviteStatus.textContent='';
  const allChannels = channels();
  const text = allChannels.filter(channel => !['voice','video','games'].includes(channel.type));
  const voice = allChannels.filter(channel => channel.type === 'voice' || channel.type === 'video');
  const games = allChannels.filter(channel => channel.type === 'games');
  const current = allChannels.find(channel => channel.id === state.channel) || text[0];
  if (current) state.channel = current.id;
  renderRankChoicePanel(current);
  const canManageChannels=hasServerPermission('manageChannels');
  els.textChannels.innerHTML = '';
  text.forEach(channel => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'channel-button' + (current && state.channel === channel.id ? ' active' : '');
    button.dataset.channelId = channel.id;
    const channelIcon = channel.type === 'ranked' ? '♜' : channel.type === 'media' ? '▧' : channel.type === 'notifications' ? '🔔' : '#';
    button.innerHTML = '<span>' + channelIcon + '</span><span>' + esc(channel.name) + '</span><span class="channel-unread" aria-label="Unread messages" hidden></span>';
    button.setAttribute('aria-pressed', String(current && state.channel === channel.id));
    if (canManageChannels && !channel.default) addChannelDeleteButton(button, channel);
    els.textChannels.appendChild(button);
    updateChannelUnreadDot(channel.id);
  });
  els.voiceChannels.innerHTML = '';
  voice.forEach(channel => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'channel-button';
    button.dataset.channelId = channel.id;
    button.innerHTML = '<span>' + (channel.type === 'video' ? '▣' : '🔊') + '</span><span>' + esc(channel.name) + '</span><span class="channel-meta">Join</span><span class="channel-unread" aria-label="Unread activity" hidden></span>';
    button.onclick = () => joinVoice(channel.id, channel.type === 'video');
    if (canManageChannels && !channel.default) addChannelDeleteButton(button, channel);
    els.voiceChannels.appendChild(button);
    updateChannelUnreadDot(channel.id);
  });
  games.forEach(channel => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'channel-button' + (current && state.channel === channel.id ? ' active' : '');
    button.dataset.channelId = channel.id;
    button.innerHTML = '<span>🎲</span><span>' + esc(channel.name) + '</span><span class="channel-unread" aria-label="Unread activity" hidden></span>';
    button.setAttribute('aria-pressed', String(current && state.channel === channel.id));
    if (canManageChannels && !channel.default) addChannelDeleteButton(button, channel);
    els.textChannels.appendChild(button);
    updateChannelUnreadDot(channel.id);
  });
  els.ownerTools.hidden = !canManageChannels;
  syncUnreadChannelWatchers(text);
  updateUnreadChannelCount();
  if (!current) {els.createPollButton.hidden=true;renderRankChoicePanel(null);renderServerPoll();return;}
  const announcementChannel = current.type === 'announcement';
  const notificationChannel = current.type === 'notifications';
  if (notificationChannel) els.serverPoll.hidden = true;
  els.createPollButton.hidden=!isServerOwner()||announcementChannel;
  renderServerPoll();
  const announcements = serverAnnouncements(state.server).reverse();
  const latest = latestAnnouncement(state.server);
  const activeServerTag = normalizeServerTag((state.user.serverTags || {})[safe(state.server.code)]);
  els.channelName.textContent = current.name;
  els.channelTopic.textContent = current.topic || '';
  els.channelPermission.textContent = state.server.freezeMode===true?'FROZEN':
    announcementChannel ? 'STAFF ONLY' : current.type === 'ranked' ? 'RANK REQUIRED' : current.type === 'media' ? 'MEDIA ONLY' : notificationChannel ? 'OWNER FEEDS' : '';
  els.announcement.hidden = !(announcementChannel && announcements.length);
  els.announcementText.replaceChildren(...announcements.map(announcement => {
    const entry = document.createElement('article');
    entry.className = 'announcement-entry';
    const label = document.createElement('small');
    label.textContent = 'OWNER ANNOUNCEMENT';
    const heading = document.createElement('div');
    heading.className = 'announcement-entry-heading';
    heading.appendChild(label);
    if (hasServerPermission('manageAnnouncements')) {
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'announcement-delete';
      remove.textContent = 'Delete';
      remove.setAttribute('aria-label', 'Delete announcement');
      remove.onclick = () => deleteAnnouncement(announcement, remove);
      heading.appendChild(remove);
    }
    const text = document.createElement('div');
    text.textContent = announcement.text;
    entry.append(heading, text);
    const announcementTag = normalizeServerTag(announcement.tag);
    if (announcementTag) {
      const tagClaim = document.createElement('div');
      tagClaim.className = 'server-tag-claim';
      const tagLabel = document.createElement('span');
      tagLabel.textContent = 'Server tag: ' + (announcementTag.emoji ? announcementTag.emoji + ' ' : '') + announcementTag.name;
      const claimButton = document.createElement('button');
      claimButton.type = 'button';
      claimButton.className = 'server-tag-claim-button';
      claimButton.dataset.tagConfig = JSON.stringify(announcementTag);
      const alreadyClaimed = activeServerTag && JSON.stringify(activeServerTag) === JSON.stringify(announcementTag);
      claimButton.textContent = alreadyClaimed ? 'Claimed' : activeServerTag ? 'Replace tag' : 'Claim tag';
      claimButton.disabled = !!alreadyClaimed;
      claimButton.setAttribute('aria-pressed', String(!!alreadyClaimed));
      claimButton.onclick = () => claimServerTag(announcement, claimButton);
      tagClaim.append(tagLabel, claimButton);
      entry.appendChild(tagClaim);
    }
    return entry;
  }));
  els.ownerComposer.hidden = !(announcementChannel && hasServerPermission('manageAnnouncements'));
  const ownerTagControls = document.getElementById('ownerTagControls');
  if (ownerTagControls) ownerTagControls.hidden = !isServerOwner();
  const notificationPanel = document.getElementById('notificationPanel');
  const notificationFeedManager = document.getElementById('notificationFeedManager');
  if (notificationPanel) notificationPanel.hidden = current.type !== 'notifications';
  if (notificationFeedManager) notificationFeedManager.hidden = !isServerOwner();
  els.messageInput.placeholder = announcementChannel ? 'Only staff can post here' : 'Message #' + current.name;
  markChannelRead(current.id, announcementChannel && latest ? latest.ts : Date.now());
  if (!latest && current.id === 'announcements') setChannelUnread('announcements', false);
  else if (latest && !announcementChannel && Number(latest.ts) > (Number(channelReadAt.announcements) || 0)) setChannelUnread('announcements', true);
  selectMessages(current.id);
  els.messageForm.hidden = announcementChannel || notificationChannel;
  refreshMessageTimeoutState();
}
function addChannelDeleteButton(channelButton, channel) { if (!isOwnerEditing()) return; const renameButton = document.createElement('button'); renameButton.className = 'channel-action channel-rename'; renameButton.type = 'button'; renameButton.title = 'Rename ' + channel.name; renameButton.textContent = '✎'; renameButton.onclick = event => { event.stopPropagation(); openRenameChannelModal(channel); }; channelButton.appendChild(renameButton); if (['general','announcements','lounge'].includes(channel.id)) return; const removeButton = document.createElement('button'); removeButton.className = 'channel-action channel-delete'; removeButton.type = 'button'; removeButton.title = 'Delete ' + channel.name; removeButton.textContent = '×'; removeButton.onclick = event => { event.stopPropagation(); openDeleteChannelModal(channel); }; channelButton.appendChild(removeButton); }
function openRenameChannelModal(channel) { if (!state.server || state.server.ownerKey !== state.user.key) return; els.modalTitle.textContent = 'Rename channel'; els.modalBody.innerHTML = '<label class="modal-label" for="renameChannelName">Channel name</label><input id="renameChannelName" class="modal-input" maxlength="24" value="' + esc(channel.name) + '"><div id="modalError" class="error"></div><button id="saveChannelName" class="primary-btn">Save name</button>'; els.modal.hidden = false; const input = document.getElementById('renameChannelName'); const error = document.getElementById('modalError'); input.focus(); input.select(); document.getElementById('saveChannelName').onclick = async () => { const name = input.value.trim(); if (!name) { error.textContent = 'Enter a channel name.'; return; } try { if (state.server.localOnly) { state.server.channels[channel.id].name = name.slice(0,24); saveLocalServers(localServers().map(server => server.code === state.server.code ? state.server : server)); } else await db.ref('serverMeta/' + state.server.code + '/channels/' + channel.id + '/name').set(name.slice(0,24)); els.modal.hidden = true; renderServer(); } catch (renameError) { error.textContent = 'Could not rename this channel.'; } }; }
function openDeleteChannelModal(channel) { els.modalTitle.textContent = 'Delete channel'; els.modalBody.innerHTML = '<p class="modal-copy">Delete <strong>#' + esc(channel.name) + '</strong>? Messages in this channel will no longer be available.</p><div id="modalError" class="error"></div><div class="modal-actions"><button id="cancelDelete" class="modal-secondary">Cancel</button><button id="confirmDelete" class="modal-danger">Delete channel</button></div>'; els.modal.hidden = false; document.getElementById('cancelDelete').onclick = () => { els.modal.hidden = true; }; document.getElementById('confirmDelete').onclick = async () => { try { if (state.server.localOnly) { delete state.server.channels[channel.id]; saveLocalServers(localServers().map(server => server.code === state.server.code ? state.server : server)); } else await db.ref('serverMeta/' + state.server.code + '/channels/' + channel.id).remove(); if (state.channel === channel.id) state.channel = 'general'; els.modal.hidden = true; renderServer(); } catch (error) { document.getElementById('modalError').textContent = 'Could not delete this channel.'; } }; }
function closePrivateDm() { state.dmFriend = null; updateDmPresenceStatus(); if (state.dmRef && state.dmHandler) state.dmRef.off('child_added', state.dmHandler); state.dmRef = null; state.dmHandler = null; }
function selectChannel(id) {
  if (!state.server || !channels().some(channel => channel.id === id)) return;
  closePrivateDm();
  leaveVoice();
  els.friendRequestsPanel.hidden = true;
  els.friendsDirectory.hidden = true;
  els.textChannelsLabel.hidden = false;
  els.textChannels.hidden = false;
  els.voiceChannelsLabel.hidden = false;
  els.voiceChannels.hidden = false;
  els.voiceMembers.hidden = false;
  els.voiceControls.hidden = false;
  els.friendsBtn.classList.remove('active');
  els.friendsBackBtn.hidden=true;
  els.friendHome.hidden = true;
  state.channel = id;
  markChannelRead(id);
  renderServer();
}
els.textChannels.addEventListener('click', event => {
  const channelButton = event.target.closest('button[data-channel-id]');
  if (!channelButton || !els.textChannels.contains(channelButton) || event.target.closest('.channel-action')) return;
  selectChannel(channelButton.dataset.channelId);
});
function defaultNexusData() {
  return {
    users: [],
    listings: [{id:'sample-1', name:'Neon alley poster', type:'art', price:120, owner:'Market'}],
    auctions: [{id:'auction-1', item:'Golden avatar frame', bid:250, bidder:'Open bid'}],
    chat: [{user:'System', text:'Welcome to Nexus. Trade, chat, and spin the daily wheel.'}],
    wheelClaims: {}
  };
}
function normalizeNexusData(saved) {
  const defaults = defaultNexusData();
  return {
    users: Array.isArray(saved && saved.users) ? saved.users : defaults.users,
    listings: Array.isArray(saved && saved.listings) ? saved.listings : defaults.listings,
    auctions: Array.isArray(saved && saved.auctions) ? saved.auctions : defaults.auctions,
    chat: Array.isArray(saved && saved.chat) ? saved.chat : defaults.chat,
    wheelClaims: saved && saved.wheelClaims && typeof saved.wheelClaims === 'object' ? saved.wheelClaims : defaults.wheelClaims
  };
}
function getBlobtownData() {
  if (state.nexusData) return state.nexusData;
  try {
    return normalizeNexusData(JSON.parse(localStorage.getItem('blobtownEconomy') || '{}'));
  } catch (error) {
    return defaultNexusData();
  }
}
function saveBlobtownData(data) {
  state.nexusData = normalizeNexusData(data);
  localStorage.setItem('blobtownEconomy', JSON.stringify(state.nexusData));
  if (!state.nexusRef) return Promise.resolve();
  return state.nexusRef.set(state.nexusData).catch(error => {
    const root = els.gamesPanel.querySelector('[data-blobtown-root]');
    if (root) setBlobtownStatus(root, 'Could not sync with the Nexus world. Check your connection.', true);
    console.error('[Sektor] Could not sync Nexus data.', error);
  });
}
async function loadNexusWorld() {
  if (state.nexusLoaded) {
    return;
  }
  if (state.nexusLoading) return;
  state.nexusLoading = true;
  try {
    if (!state.nexusRef) {
      state.nexusRef = db.ref('nexus/sharedWorld');
      state.nexusHandler = snapshot => {
        state.nexusData = normalizeNexusData(snapshot.val() || {});
        if (state.nexusInitialized) {
          state.nexusLoaded = true;
          state.nexusError = '';
        }
      };
      state.nexusRef.on('value', state.nexusHandler);
    }
    const snapshot = await state.nexusRef.get();
    if (snapshot.exists()) {
      state.nexusData = normalizeNexusData(snapshot.val());
      state.nexusInitialized = true;
      state.nexusLoaded = true;
      state.nexusError = '';
    } else {
      let initial = defaultNexusData();
      try {
        const saved = JSON.parse(localStorage.getItem('blobtownEconomy') || 'null');
        if (saved && typeof saved === 'object') initial = normalizeNexusData(saved);
      } catch (error) {}
      await saveBlobtownData(initial);
      state.nexusInitialized = true;
      state.nexusLoaded = true;
      state.nexusError = '';
    }
  } catch (error) {
    state.nexusLoaded = false;
    state.nexusError = 'Could not connect to the Nexus world. Check the server and try again.';
    showError(state.nexusError);
  } finally {
    state.nexusLoading = false;
  }
}
function getBlobtownSession() {
  try {
    const raw = localStorage.getItem('blobtownSession');
    return raw ? JSON.parse(raw) : null;
  } catch (error) {
    return null;
  }
}
function setBlobtownSession(user) { localStorage.setItem('blobtownSession', JSON.stringify(user)); }
function clearBlobtownSession() { localStorage.removeItem('blobtownSession'); }
function blobtownCurrencyName() { return 'Sektorium'; }
function cloneBlobtownUsers() {
  const data = getBlobtownData();
  if (!data.users.length) return [];
  return data.users.map(user => ({...user}));
}
function blobtownCurrentUser() {
  const session = getBlobtownSession();
  if (!session) return null;
  const data = getBlobtownData();
  return data.users.find(user => user.username === session.username) || null;
}
function setBlobtownStatus(root, message, isError) {
  const status = root && root.querySelector('[data-blobtown-status]');
  if (!status) return;
  status.textContent = message || '';
  status.classList.toggle('blobtown-status-error', !!isError);
}
function blobtownUpdateBalances(data, username, delta) {
  const user = data.users.find(item => item.username === username);
  if (!user) return;
  user.balance = Math.max(0, Number(user.balance || 0) + Number(delta || 0));
}
function renderGamesPanel(active, standalone = false) {
  const games = [
    {id:'would-you-rather',icon:'🤔',name:'Would You Rather',desc:'Vote on a silly dilemma and compare the results.'},
    {id:'trivia-blitz',icon:'🧠',name:'Trivia Blitz',desc:'Answer questions and race for the high score.'},
    {id:'rock-paper-scissors',icon:'✊',name:'Rock Paper Scissors',desc:'Play a best-of-three match against another member.'},
    {id:'color-clash',icon:'🃏',name:'Color Clash',desc:'Match colors or numbers and play your cards to win.'},
    {id:'prompt-party',icon:'💬',name:'Prompt Party',desc:'Fill in an original prompt; the host picks the funniest answer.'},
  ];
  const activeGame = games.find(game => game.id === (active && active.gameId));
  const blobtownMarkup = activeGame && activeGame.id === 'blobtown-2d' ? `
    <div class="blobtown-panel" data-blobtown-root>
      <div class="blobtown-copy">
        <div class="blobtown-kicker">Nexus · social economy</div>
        <p>Join a shared world to trade items, bid in auctions, chat with other players, and spin the daily wheel. The world is shared by everyone connected to the same multiplayer server.</p>
        <div class="blobtown-tags"><span>Auctions</span><span>Marketplace</span><span>Live chat</span><span>Daily wheel</span></div>
        <div class="blobtown-stats"><span>500 <strong>${blobtownCurrencyName()}</strong> starter wallet</span><span>${useLanBackend ? 'Shared server world' : 'This browser only'}</span></div>
      </div>
      <div class="blobtown-coin-wrap"><div class="blobtown-coin" aria-label="${blobtownCurrencyName()} currency"><span>S</span></div></div>
      <div class="blobtown-eco">
        <div class="blobtown-status" data-blobtown-status>${state.nexusError ? esc(state.nexusError) : state.nexusLoaded ? '' : 'Connecting to the Nexus world…'}</div>
        ${!state.nexusLoaded ? '' : (() => {
          const session = getBlobtownSession();
          const data = getBlobtownData();
          const user = session ? data.users.find(entry => entry.username === session.username) : null;
          if (!user) {
            return `
              <div class="blobtown-auth-box">
                <div class="blobtown-auth-row">
                  <input data-blobtown-username placeholder="Username" maxlength="20">
                  <input data-blobtown-password type="password" placeholder="Password" maxlength="32">
                </div>
                <div class="blobtown-auth-actions">
                  <button type="button" data-blobtown-action="signup">Create account</button>
                  <button type="button" data-blobtown-action="login">Log in</button>
                </div>
              </div>
            `;
          }
          const today = new Date().toISOString().slice(0,10);
          const alreadySpun = user.lastWheelDate === today;
          return `
            <div class="blobtown-wallet-row">
              <div>
                <strong>${esc(user.username)}</strong>
                <small>${user.balance} ${esc(blobtownCurrencyName())}</small>
              </div>
            <div class="blobtown-wallet-actions">
              <button type="button" data-blobtown-spin ${alreadySpun ? 'disabled' : ''}>${alreadySpun ? 'Wheel done' : 'Spin daily wheel'}</button>
            </div>
          </div>
          <div class="blobtown-form-box">
              <div class="blobtown-form-row">
                <input data-blobtown-listing-name placeholder="Item name" maxlength="32">
                <input data-blobtown-listing-price placeholder="Price" type="number" min="1" max="99999">
              </div>
              <div class="blobtown-form-row">
                <select data-blobtown-listing-type>
                  <option value="art">Art</option>
                  <option value="sound">Sound</option>
                  <option value="video">Video</option>
                  <option value="item">Item</option>
                </select>
                <label class="blobtown-upload-label">
                  Add media
                  <input data-blobtown-media type="file" accept="audio/*,video/*,image/*">
                </label>
              </div>
              <button type="button" data-blobtown-list-item>Sell item</button>
            </div>
          `;
        })()}
        <div class="blobtown-section">
            <div class="blobtown-section-title">Nexus marketplace</div>
          <div class="blobtown-list">
            ${(() => {
              const data = getBlobtownData();
              const items = data.listings.length ? data.listings.slice(-25) : [{id:'sample-1', name:'Neon alley poster', type:'art', price:120, owner:'Market'}];
              return items.map(item => `
                <div class="blobtown-item">
                  <div>
                    <strong>${esc(item.name)}</strong>
                    <small>${esc(item.type)} · ${Number(item.price || 0)} ${esc(blobtownCurrencyName())}</small>
                  </div>
                  <button type="button" data-blobtown-buy="${esc(item.id)}">Buy</button>
                </div>
              `).join('');
            })()}
          </div>
        </div>
        <div class="blobtown-section">
          <div class="blobtown-section-title">Nexus auction room</div>
          <div class="blobtown-list">
            ${(() => {
              const data = getBlobtownData();
              const auctions = data.auctions.length ? data.auctions.slice(-25) : [{id:'auction-1', item:'Golden avatar frame', bid:250, bidder:'Open bid'}];
              return auctions.map(item => `
                <div class="blobtown-item">
                  <div>
                    <strong>${esc(item.item)}</strong>
                    <small>High bid ${Number(item.bid || 0)} ${esc(blobtownCurrencyName())} · ${esc(item.bidder || 'Open bid')}</small>
                  </div>
                  <button type="button" data-blobtown-bid="${esc(item.id)}">Bid +25</button>
                </div>
              `).join('');
            })()}
          </div>
        </div>
        <div class="blobtown-section">
          <div class="blobtown-section-title">Nexus live chat</div>
          <div class="blobtown-chat-box">
            ${(() => {
              const data = getBlobtownData();
              return (data.chat || []).slice(-6).map(message => `<div class="blobtown-chat-line"><strong>${esc(message.user || 'Unknown')}:</strong> <span>${esc(message.text || '')}</span></div>`).join('');
            })()}
          </div>
          <div class="blobtown-chat-input-row">
            <input data-blobtown-chat-input maxlength="180" placeholder="Say something in Nexus...">
            <button type="button" data-blobtown-chat-send>Send</button>
          </div>
        </div>
      </div>
    </div>
  ` : '';

  const activePlayerKey=safe(state.user?.key);
  const gameCards=games.map(game=>{
    const sameGame=active?.gameId===game.id;
    const waiting=active?.status==='waiting';
    const finished=active?.status==='finished';
    const isPlayer=!!active?.players?.[activePlayerKey];
    let label=finished?(sameGame?'New match':'Start game'):'Start game';
    let disabled=!!state.server?.localOnly;
    let title=disabled?'Multiplayer games need an online server.':'';
    if(active&&!finished){
      if(sameGame){
        if(waiting)label=isPlayer?'Open game':'Join game';
        else if(isPlayer)label='Open game';
        else {label='In progress';disabled=true;title='This match has already started.';}
      }else{
        label='Finish current game';
        disabled=true;
        title='Finish or cancel the active match before starting another game.';
      }
    }
    return '<article class="game-card"><div class="game-icon">'+game.icon+'</div><div class="game-card-copy"><strong>'+game.name+'</strong><small>'+game.desc+'</small></div><button type="button" data-game="'+game.id+'"'+(disabled?' disabled':'')+(title?' title="'+title+'"':'')+'>'+label+'</button></article>';
  }).join('');
  els.gamesPanel.innerHTML = standalone
    ? '<div class="games-heading"><strong>Nexus</strong><span>' + (useLanBackend ? 'Shared multiplayer world' : 'Local world · not multiplayer') + '</span></div>' + blobtownMarkup
    : '<div class="games-heading"><strong>Party games</strong><span>Playable rounds · shared with this server</span></div>' + gameCards + (state.server?.localOnly?'<p class="games-status">Playable multiplayer rounds are available on online servers.</p>':'') + '<div data-game-round></div>' + blobtownMarkup;

  els.gamesPanel.querySelectorAll('[data-game]').forEach(button => {
    button.onclick = () => startPartyGame(button.dataset.game);
  });
  if(!standalone&&!state.server?.localOnly)renderPartyGame(active);

  const blobtownRoot = els.gamesPanel.querySelector('[data-blobtown-root]');
  if (!blobtownRoot) return;
  if (state.nexusLoaded) setBlobtownStatus(blobtownRoot, '');

  const authAction = event => {
    const current = event.currentTarget;
    const root = current.closest('[data-blobtown-root]');
    const username = (root.querySelector('[data-blobtown-username]') || {}).value || '';
    const password = (root.querySelector('[data-blobtown-password]') || {}).value || '';
    const action = current.dataset.blobtownAction;
    try {
      const data = getBlobtownData();
      const cleanName = username.trim().replace(/[^a-zA-Z0-9_]/g, '').slice(0, 20);
      if (cleanName.length < 3 || password.length < 4) throw new Error('Use a 3+ character username and 4+ character password.');
      if (action === 'signup') {
        if (data.users.some(user => user.username.toLowerCase() === cleanName.toLowerCase())) throw new Error('That username is already taken.');
        const user = {username: cleanName, password, balance: 500, lastWheelDate: null};
        data.users.push(user);
        saveBlobtownData(data);
        setBlobtownSession(user);
        setBlobtownStatus(root, 'Welcome to Nexus. Your starter wallet is 500 Sektorium.', false);
      } else {
        const user = data.users.find(item => item.username.toLowerCase() === cleanName.toLowerCase() && item.password === password);
        if (!user) throw new Error('No matching account was found.');
        setBlobtownSession({username: user.username});
        setBlobtownStatus(root, 'Logged in to Nexus.', false);
      }
      renderGamesPanel(active, standalone);
    } catch (error) {
      setBlobtownStatus(root, error.message || 'Could not update Nexus.', true);
    }
  };

  const signupButton = blobtownRoot.querySelector('[data-blobtown-action="signup"]');
  const loginButton = blobtownRoot.querySelector('[data-blobtown-action="login"]');
  if (signupButton) signupButton.onclick = authAction;
  if (loginButton) loginButton.onclick = authAction;

  const spinButton = blobtownRoot.querySelector('[data-blobtown-spin]');
  if (spinButton) {
    spinButton.onclick = () => {
      const user = blobtownCurrentUser();
      if (!user) {
        setBlobtownStatus(blobtownRoot, 'Create a Nexus account first.', true);
        return;
      }
      const data = getBlobtownData();
      const today = new Date().toISOString().slice(0,10);
      if (user.lastWheelDate === today) {
        setBlobtownStatus(blobtownRoot, 'You already spun the wheel today.', true);
        return;
      }
      const rewards = [25, 40, 60, 75, 100, 125, 150, 200, 250, 300];
      const reward = rewards[Math.floor(Math.random() * rewards.length)];
      const userEntry = data.users.find(entry => entry.username === user.username);
      if (!userEntry) return;
      userEntry.lastWheelDate = today;
      userEntry.balance = Number(userEntry.balance || 0) + reward;
      data.wheelClaims = data.wheelClaims || {};
      data.wheelClaims[user.username] = today;
      data.chat = Array.isArray(data.chat) ? data.chat : [];
      data.chat.push({user:'Wheel', text:'You landed a ' + reward + ' ' + blobtownCurrencyName() + ' prize.'});
      saveBlobtownData(data);
      setBlobtownStatus(blobtownRoot, 'Daily wheel spin: +' + reward + ' ' + blobtownCurrencyName() + '!', false);
      renderGamesPanel(active, standalone);
    };
  }

  const sellButton = blobtownRoot.querySelector('[data-blobtown-list-item]');
  if (sellButton) {
    sellButton.onclick = () => {
      try {
        const user = blobtownCurrentUser();
        if (!user) throw new Error('Sign in to sell an item.');
        const data = getBlobtownData();
        const nameInput = blobtownRoot.querySelector('[data-blobtown-listing-name]');
        const priceInput = blobtownRoot.querySelector('[data-blobtown-listing-price]');
        const typeInput = blobtownRoot.querySelector('[data-blobtown-listing-type]');
        const mediaInput = blobtownRoot.querySelector('[data-blobtown-media]');
        const name = (nameInput && nameInput.value || '').trim();
        const price = Number(priceInput && priceInput.value || 0);
        const type = (typeInput && typeInput.value) || 'item';
        if (!name || !Number.isFinite(price) || price <= 0) throw new Error('Add an item name and a valid price.');
        const listing = {id: 'listing-' + Date.now() + '-' + Math.random().toString(16).slice(2), name, type, price, owner: user.username};
        if (mediaInput && mediaInput.files && mediaInput.files[0]) {
          const file = mediaInput.files[0];
          const reader = new FileReader();
          reader.onload = () => {
            listing.mediaData = String(reader.result || '');
            listing.mediaType = file.type || type;
            data.listings.push(listing);
            saveBlobtownData(data);
            setBlobtownStatus(blobtownRoot, 'Listing posted to the Nexus shop.', false);
            renderGamesPanel(active, standalone);
          };
          reader.readAsDataURL(file);
          return;
        }
        data.listings.push(listing);
        saveBlobtownData(data);
        setBlobtownStatus(blobtownRoot, 'Listing posted to the Nexus shop.', false);
        renderGamesPanel(active, standalone);
      } catch (error) {
        setBlobtownStatus(blobtownRoot, error.message || 'Could not list that item.', true);
      }
    };
  }

  const buyButtonList = blobtownRoot.querySelectorAll('[data-blobtown-buy]');
  buyButtonList.forEach(button => {
    button.onclick = () => {
      try {
        const user = blobtownCurrentUser();
        if (!user) throw new Error('Create a Nexus account to buy items.');
        const data = getBlobtownData();
        const listing = data.listings.find(item => item.id === button.dataset.blobtownBuy);
        if (!listing) throw new Error('That listing is no longer available.');
        const buyer = data.users.find(entry => entry.username === user.username);
        if (!buyer) throw new Error('Your account could not be found.');
        if (Number(buyer.balance || 0) < Number(listing.price || 0)) throw new Error('You do not have enough ' + blobtownCurrencyName() + '.');
        buyer.balance = Number(buyer.balance || 0) - Number(listing.price || 0);
        if (listing.owner && listing.owner !== 'Market') {
          const owner = data.users.find(entry => entry.username === listing.owner);
          if (owner) owner.balance = Number(owner.balance || 0) + Number(listing.price || 0);
        }
        data.listings = data.listings.filter(item => item.id !== listing.id);
        data.chat.push({user:'Market', text: buyer.username + ' bought ' + listing.name + ' for ' + listing.price + ' ' + blobtownCurrencyName() + '.'});
        saveBlobtownData(data);
        setBlobtownStatus(blobtownRoot, 'Purchase complete. ' + listing.name + ' is in your collection.', false);
        renderGamesPanel(active, standalone);
      } catch (error) {
        setBlobtownStatus(blobtownRoot, error.message || 'Could not complete that purchase.', true);
      }
    };
  });

  const bidButtons = blobtownRoot.querySelectorAll('[data-blobtown-bid]');
  bidButtons.forEach(button => {
    button.onclick = () => {
      try {
        const user = blobtownCurrentUser();
        if (!user) throw new Error('Create a Nexus account to place a bid.');
        const data = getBlobtownData();
        const auction = data.auctions.find(item => item.id === button.dataset.blobtownBid);
        if (!auction) throw new Error('That auction is no longer active.');
        const buyer = data.users.find(entry => entry.username === user.username);
        if (!buyer) throw new Error('Your account could not be found.');
        const newBid = Number(auction.bid || 0) + 25;
        if (Number(buyer.balance || 0) < newBid) throw new Error('You need more ' + blobtownCurrencyName() + ' to outbid that entry.');
        auction.bid = newBid;
        auction.bidder = user.username;
        data.chat.push({user:'Auction', text: user.username + ' bid ' + newBid + ' ' + blobtownCurrencyName() + ' on ' + auction.item + '.'});
        saveBlobtownData(data);
        setBlobtownStatus(blobtownRoot, 'Your bid is now the leading offer.', false);
        renderGamesPanel(active, standalone);
      } catch (error) {
        setBlobtownStatus(blobtownRoot, error.message || 'Could not place that bid.', true);
      }
    };
  });

  const chatSend = blobtownRoot.querySelector('[data-blobtown-chat-send]');
  if (chatSend) {
    chatSend.onclick = () => {
      const user = blobtownCurrentUser();
      const input = blobtownRoot.querySelector('[data-blobtown-chat-input]');
      const text = (input && input.value || '').trim();
      if (!text) return;
      if (!user) {
        setBlobtownStatus(blobtownRoot, 'Sign in to chat in Nexus.', true);
        return;
      }
      const data = getBlobtownData();
      data.chat = Array.isArray(data.chat) ? data.chat : [];
      data.chat.push({user:user.username, text});
      saveBlobtownData(data);
      if (input) input.value = '';
      renderGamesPanel(active, standalone);
    };
  }

};
const partyGameNames={'would-you-rather':'Would You Rather','trivia-blitz':'Trivia Blitz','rock-paper-scissors':'Rock Paper Scissors','color-clash':'Color Clash','prompt-party':'Prompt Party'};
const partyGameColors={red:'#f06464',blue:'#5a91ed',green:'#56bc7b',yellow:'#f1cd54'};
const wouldYouRatherQuestions=[
  ['Explore a new planet','Explore the deepest ocean'],
  ['Always have perfect weather','Always find a great parking spot'],
  ['Talk to animals','Speak every human language'],
  ['Have a tiny dragon friend','Have a friendly robot helper'],
  ['Only eat crunchy food','Only eat soft food']
];
const triviaQuestions=[
  {question:'Which planet is known as the Red Planet?',choices:['Venus','Mars','Jupiter','Mercury'],answer:1},
  {question:'How many sides does a hexagon have?',choices:['Five','Six','Seven','Eight'],answer:1},
  {question:'What is the largest ocean on Earth?',choices:['Atlantic','Indian','Arctic','Pacific'],answer:3},
  {question:'Which animal is the tallest?',choices:['Elephant','Giraffe','Ostrich','Camel'],answer:1},
  {question:'What is the name of our galaxy?',choices:['Andromeda','Whirlpool','Milky Way','Sombrero'],answer:2},
  {question:'Which instrument has keys, pedals, and strings?',choices:['Piano','Flute','Drum','Trumpet'],answer:0}
];
const promptPartyQuestions=[
  'The server meeting was going well until someone brought up ___.',
  'The secret ingredient in the ultimate snack is ___.',
  'I knew the adventure was in trouble when the map started showing ___.',
  'The newest server rule: absolutely no ___ after midnight.',
  'The award for most unexpected invention goes to ___.',
  'The dragon agreed to leave town in exchange for ___.',
  'The group chat went quiet after someone posted ___.',
  'A tiny robot arrived with one important message: ___.'
];
function partyGameId() { return globalThis.crypto?.randomUUID?.()||Math.random().toString(36).slice(2)+Date.now().toString(36); }
function createColorClashDeck() {
  const deck=[];
  Object.keys(partyGameColors).forEach(color=>{for(let value=0;value<=9;value++){deck.push({id:partyGameId(),color,value});if(value>0)deck.push({id:partyGameId(),color,value});}});
  for(let i=deck.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[deck[i],deck[j]]=[deck[j],deck[i]];}
  return deck;
}
function partyPlayerRecord() { return {key:state.user.key,name:String(state.user.username||'Player').slice(0,32)}; }
function makePartyGame(gameId) {
  const player=partyPlayerRecord(),key=safe(player.key);
  const game={gameId,matchId:partyGameId(),hostKey:player.key,startedBy:player.key,status:'waiting',players:{[key]:player},startedAt:Date.now()};
  if(gameId==='color-clash'){
    const deck=createColorClashDeck(),hand=deck.splice(0,7);
    game.players[key]={...player,hand};game.playerOrder=[player.key];game.deck=deck;game.discard=[deck.pop()];game.turn=player.key;
  } else if(gameId==='prompt-party') {
    game.submissions={};game.scores={};game.round=0;
  } else if(gameId==='rock-paper-scissors') {
    game.choices={};game.scores={[key]:0};game.round=1;
  } else if(gameId==='would-you-rather') {
    game.questionIndex=Math.floor(Math.random()*wouldYouRatherQuestions.length);game.votes={};
  } else if(gameId==='trivia-blitz') {
    game.questionIndex=0;game.answers={};game.scores={[key]:0};
  }
  return game;
}
function partyGameQuestion(game) {
  if(game.gameId==='would-you-rather')return wouldYouRatherQuestions[Number(game.questionIndex||0)%wouldYouRatherQuestions.length];
  if(game.gameId==='trivia-blitz')return triviaQuestions[Number(game.questionIndex||0)%triviaQuestions.length];
  return null;
}
function partyGameError(message) {
  const status=els.gamesPanel.querySelector('[data-game-error]');
  if(status)status.textContent=message;
  else showError(message);
}
function renderPartyGame(game) {
  const root=els.gamesPanel.querySelector('[data-game-round]');
  if(!root)return;
  if(!game){root.innerHTML='<p class="games-status">Choose a game to start a new round-based match. Other server members can join from this channel.</p>';return;}
  const gameName=partyGameNames[game.gameId]||'Party game';
  const players=game.players||{},playerKey=safe(state.user.key),player=players[playerKey],isHost=game.hostKey===state.user.key;
  const count=Object.keys(players).length;
  const participants=Object.values(players).map(item=>esc(item.name||'Player')).join(' · ');
  let content='';
  if(game.gameId==='color-clash'){
    const top=game.discard?.at(-1),hand=player?.hand||[],myTurn=!!player&&game.status==='playing'&&game.turn===state.user.key;
    const handMarkup=hand.map(card=>'<button type="button" class="party-card" style="--card-color:'+partyGameColors[card.color]+'" data-game-action="play-card" data-card-id="'+esc(card.id)+'"'+(!myTurn||!top||(card.color!==top.color&&card.value!==top.value)?' disabled':'')+'>'+esc(String(card.value))+'</button>').join('');
    content='<div class="party-game-table"><strong>Discard pile</strong><span class="party-card party-discard" style="--card-color:'+partyGameColors[top?.color]+'">'+(top?esc(String(top.value)):'—')+'</span><span>'+Object.values(players).map(item=>esc(item.name)+': '+(item.hand?.length||0)+' cards').join(' · ')+'</span></div><h4>Your hand</h4><div class="party-card-hand">'+(handMarkup||'<span>Join the waiting match to get a hand.</span>')+'</div><div class="party-game-actions">'+(myTurn?'<button type="button" data-game-action="draw">Draw a card and pass</button>':'')+(game.status==='finished'&&isHost?'<button type="button" data-game-action="new">New match</button>':'')+'</div>';
  } else if(game.gameId==='would-you-rather'){
    const question=partyGameQuestion(game)||[];
    const votes=game.votes||{},voted=!!votes[playerKey];
    content='<h4>'+(game.status==='waiting'?'Waiting for the host to start':esc(question[0]||'Would you rather…?'))+'</h4>'+(game.status==='waiting'&&isHost?'<button type="button" data-game-action="start-round"'+(count<2?' disabled':'')+'>Start voting</button>':'')+'<div class="party-game-actions">'+question.map((choice,index)=>'<button type="button" data-game-action="vote" data-choice="'+index+'"'+(!player||game.status!=='playing'||voted?' disabled':'')+'>'+esc(choice)+'</button>').join('')+'</div>';
    if(game.status==='roundComplete'||game.status==='finished'){const totals=[0,0];Object.values(votes).forEach(vote=>{if(Number.isInteger(vote.choice))totals[vote.choice]++;});content+='<p class="party-game-result">Results: '+esc(question[0])+' — '+totals[0]+' · '+esc(question[1])+' — '+totals[1]+'</p>'+(isHost&&game.status==='roundComplete'?'<button type="button" data-game-action="next">Next question</button>':'');}
  } else if(game.gameId==='trivia-blitz'){
    const question=partyGameQuestion(game),answers=game.answers||{},answered=!!answers[playerKey];
    content='<h4>'+(game.status==='waiting'?'Waiting for the host to start':esc(question?.question||'Trivia'))+'</h4>'+(game.status==='waiting'&&isHost?'<button type="button" data-game-action="start-round"'+(count<2?' disabled':'')+'>Start trivia</button>':'')+'<div class="party-game-actions">'+(question?.choices||[]).map((choice,index)=>'<button type="button" data-game-action="answer" data-choice="'+index+'"'+(!player||game.status!=='playing'||answered?' disabled':'')+'>'+esc(choice)+'</button>').join('')+'</div>';
    content+='<p class="party-game-result">Score: '+Object.values(players).map(item=>esc(item.name)+': '+Number(game.scores?.[safe(item.key)]||0)).join(' · ')+'</p>';
    if(game.status==='roundComplete'||game.status==='finished')content+='<p class="party-game-result">Correct answer: '+esc(question?.choices?.[question.answer]||'')+'</p>'+(isHost&&game.status==='roundComplete'?'<button type="button" data-game-action="next">Next question</button>':'');
  } else if(game.gameId==='rock-paper-scissors'){
    const choices=game.choices||{},picked=!!choices[playerKey];
    content='<p>First to two round wins. '+Object.values(players).map(item=>esc(item.name)+': '+Number(game.scores?.[safe(item.key)]||0)).join(' · ')+'</p><div class="party-game-actions">'+['rock','paper','scissors'].map(choice=>'<button type="button" data-game-action="rps-pick" data-choice="'+choice+'"'+(!player||game.status!=='playing'||picked?' disabled':'')+'>'+choice[0].toUpperCase()+choice.slice(1)+'</button>').join('')+'</div>';
    if(game.status==='roundComplete'||game.status==='finished'){const winner=game.roundWinner?players[safe(game.roundWinner)]?.name:'Tie';content+='<p class="party-game-result">Round '+Number(game.round||1)+': '+(game.roundWinner?esc(winner||'A player')+' wins with '+esc(choices[safe(game.roundWinner)]||'')+'.':'It is a tie.')+'</p>'+(isHost&&game.status==='roundComplete'?'<button type="button" data-game-action="next">Next round</button>':'');}
    if(game.status==='finished')content+=game.winner?'<p class="party-game-result">'+esc(players[safe(game.winner)]?.name||'A player')+' won the match!</p>':'<p class="party-game-result">Match ended by the host.</p>';
  } else if(game.gameId==='prompt-party'){
    const submissions=game.submissions||{};
    if(game.status==='waiting')content='<p>'+(isHost?'Start when at least two players are in the room.':'Waiting for the host to start a round.')+'</p>'+(isHost?'<button type="button" data-game-action="prompt-start"'+(count<2?' disabled':'')+'>Start round</button>':'');
    else if(game.status==='answering')content='<blockquote class="party-game-prompt">'+esc(game.prompt||'')+'</blockquote>'+(player&&!submissions[playerKey]?'<form data-prompt-submit class="party-game-form"><label>Write your answer<input name="answer" maxlength="160" required></label><button type="submit">Submit answer</button></form>':'<p>Submitted '+Object.keys(submissions).length+'/'+count+' answers.</p>');
    else if(game.status==='judging')content='<blockquote class="party-game-prompt">'+esc(game.prompt||'')+'</blockquote>'+(isHost?Object.entries(submissions).map(([key,answer],index)=>'<button type="button" class="party-answer" data-game-action="prompt-choose" data-player-key="'+esc(key)+'">Answer '+(index+1)+': '+esc(answer.text)+'</button>').join(''):'<p>All answers are in. The host is choosing a winner.</p>');
    else if(game.status==='finished'&&!game.winner)content='<blockquote class="party-game-prompt">'+esc(game.prompt||'')+'</blockquote><p class="party-game-result">Match ended by the host.</p>';
    else content='<blockquote class="party-game-prompt">'+esc(game.prompt||'')+'</blockquote><p class="party-game-result">'+esc(players[safe(game.winner)]?.name||'A player')+' won: “'+esc(submissions[safe(game.winner)]?.text||'')+'”</p>'+(isHost?'<button type="button" data-game-action="prompt-next">Start next round</button>':'');
    if(game.scores)content+='<p class="party-game-result">Wins: '+Object.values(players).map(item=>esc(item.name)+': '+Number(game.scores?.[safe(item.key)]||0)).join(' · ')+'</p>';
  }
  const playerLimit=game.gameId==='color-clash'||game.gameId==='rock-paper-scissors'?2:game.gameId==='prompt-party'?6:8;
  if(game.status==='waiting'&&isHost)content+='<button type="button" data-game-action="cancel">Cancel match</button>';
  else if(game.status!=='finished'&&isHost)content+='<button type="button" data-game-action="end">End match</button>';
  let message=game.status==='waiting'?'Waiting for players · '+count+'/'+playerLimit:game.status==='playing'?'Round in progress':game.status==='answering'?'Waiting for everyone to submit':game.status==='judging'?'The host is judging answers':game.status==='roundComplete'?'Round complete':(players[safe(game.winner)]?.name||'A player')+' won!';
  if(game.gameId==='color-clash'&&game.status==='playing')message=game.turn===state.user.key?'Your turn — play a matching color or number.':(players[safe(game.turn)]?.name||'Opponent')+' is playing.';
  if(game.endedByHost)message='Match ended by the host.';
  else if(game.gameId==='trivia-blitz'&&game.status==='finished')message=game.winner?(players[safe(game.winner)]?.name||'A player')+' won Trivia Blitz!':'Trivia Blitz finished in a tie.';
  root.innerHTML='<section class="party-round-panel"><div class="party-round-heading"><strong>'+esc(gameName)+'</strong><span>'+message+'</span></div><p class="party-player-list">Players: '+(participants||'None')+'</p><div data-game-error class="games-status" role="status" aria-live="polite"></div>'+content+'</section>';
  root.querySelectorAll('[data-game-action]').forEach(button=>button.onclick=()=>handlePartyGameAction(button.dataset.gameAction,button.dataset));
  const answerForm=root.querySelector('[data-prompt-submit]');
  if(answerForm)answerForm.onsubmit=event=>{event.preventDefault();handlePartyGameAction('prompt-submit',{text:new FormData(answerForm).get('answer')});};
}
function partyGameRef() {
  if(state.gameRef)return state.gameRef;
  if(!state.server||!state.channel)throw new Error('Choose a server Games channel first.');
  return db.ref('serverGames/'+state.server.code+'/'+safe(state.channel)+'/active');
}
async function updatePartyGame(mutator) {
  if(!state.server||state.server.localOnly)throw new Error('Playable multiplayer games need an online server.');
  let failure=null;
  const result=await partyGameRef().transaction(current=>{
    try {return mutator(current);}
    catch(error){failure=error;return undefined;}
  });
  if(!result.committed)throw failure||new Error('The game changed before your move could be saved. Try again.');
  renderPartyGame(result.snapshot.val());
}
async function startPartyGame(gameId) {
  try {
    await updatePartyGame(current=>{
      if(!partyGameNames[gameId])throw new Error('That game is unavailable.');
      if(!current||current.status==='finished')return makePartyGame(gameId);
      if(current.gameId!==gameId)throw new Error('Finish the current match before starting another game.');
      if(!current.status) {
        current.status='waiting';
        current.hostKey=current.hostKey||current.startedBy;
        const normalized={};
        Object.entries(current.players||{}).forEach(([key,item])=>{const playerKey=item.key||key;normalized[safe(playerKey)]={...item,key:playerKey};});
        current.players=normalized;
      }
      if(current.players?.[safe(state.user.key)])return current;
      if(current.status!=='waiting')throw new Error('This round has already started.');
      const maxPlayers=gameId==='color-clash'||gameId==='rock-paper-scissors'?2:gameId==='prompt-party'?6:8;
      if(Object.keys(current.players||{}).length>=maxPlayers)throw new Error('This game is full.');
      const player=partyPlayerRecord(),key=safe(player.key);
      current.players=current.players||{};current.players[key]=player;
      if(gameId==='color-clash'){
        const hand=current.deck.splice(0,7);current.players[key]={...player,hand};current.playerOrder=[...(current.playerOrder||[]),player.key];
        current.status='playing';current.turn=current.playerOrder[0];
      } else if(gameId==='rock-paper-scissors') {
        current.status='playing';
      }
      if(gameId==='rock-paper-scissors')current.scores[key]=Number(current.scores[key]||0);
      if(gameId==='trivia-blitz')current.scores[key]=Number(current.scores[key]||0);
      return current;
    });
  } catch(error){partyGameError('Could not join that game: '+error.message);}
}
async function handlePartyGameAction(action,data) {
  try {
    await updatePartyGame(current=>{
      if(!current)throw new Error('This match is no longer active.');
      if(action==='new') {
        if(current.gameId!=='color-clash'||current.status!=='finished'||current.hostKey!==state.user.key)throw new Error('Only the host can start a new Color Clash match after this one ends.');
        return makePartyGame(current.gameId);
      }
      if(current.status==='finished')throw new Error('This match is no longer active.');
      const key=safe(state.user.key),player=current.players?.[key],isHost=current.hostKey===state.user.key;
      if(!player)throw new Error('Join the match before playing.');
      if(action==='cancel'){
        if(!isHost||current.status!=='waiting')throw new Error('Only the host can cancel a waiting match.');
        return null;
      }
      if(action==='end'){
        if(!isHost||current.status==='waiting')throw new Error('Only the host can end an active match; cancel it while it is waiting.');
        current.status='finished';
        current.winner='';
        current.endedByHost=true;
        return current;
      }
      if(action==='draw'){
        if(current.gameId!=='color-clash'||current.status!=='playing'||current.turn!==state.user.key)throw new Error('It is not your turn.');
        if(!current.deck?.length){const top=current.discard.pop();current.deck=current.discard.splice(0);for(let i=current.deck.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[current.deck[i],current.deck[j]]=[current.deck[j],current.deck[i]];}current.discard=[top];}
        if(!current.deck.length)throw new Error('No cards remain to draw.');
        player.hand.push(current.deck.pop());current.turn=current.playerOrder.find(item=>item!==state.user.key)||state.user.key;return current;
      }
      if(action==='play-card'){
        if(current.gameId!=='color-clash'||current.status!=='playing'||current.turn!==state.user.key)throw new Error('It is not your turn.');
        const index=player.hand.findIndex(card=>card.id===data.cardId),top=current.discard?.at(-1);
        if(index<0||!top)throw new Error('That card is no longer available.');
        const [card]=player.hand.splice(index,1);
        if(card.color!==top.color&&card.value!==top.value)throw new Error('Play a card matching the color or number.');
        current.discard.push(card);
        if(!player.hand.length){current.status='finished';current.winner=state.user.key;}
        else current.turn=current.playerOrder.find(item=>item!==state.user.key)||state.user.key;
        return current;
      }
      if(action==='start-round'){
        if(!isHost||current.status!=='waiting'||Object.keys(current.players||{}).length<2||!['would-you-rather','trivia-blitz'].includes(current.gameId))throw new Error('The host can start the round when at least two players have joined.');
        current.status='playing';
        if(current.gameId==='would-you-rather')current.votes={};
        if(current.gameId==='trivia-blitz')current.answers={};
        return current;
      }
      if(action==='vote'||action==='answer'){
        const isTrivia=current.gameId==='trivia-blitz',mapName=isTrivia?'answers':'votes';
        if((!isTrivia&&current.gameId!=='would-you-rather')||current.status!=='playing')throw new Error('This round is not accepting votes.');
        current[mapName]=current[mapName]||{};
        if(current[mapName][key])throw new Error('You already answered this round.');
        const choice=Number(data.choice),question=partyGameQuestion(current);
        if(!Number.isInteger(choice)||choice<0||choice>=(isTrivia?question.choices.length:2))throw new Error('Choose one of the available answers.');
        current[mapName][key]={choice};
        if(isTrivia&&choice===question.answer){current.scores=current.scores||{};current.scores[key]=Number(current.scores[key]||0)+1;}
        if(Object.keys(current[mapName]).length>=Object.keys(current.players||{}).length)current.status='roundComplete';
        return current;
      }
      if(action==='next'){
        if(!isHost||current.status!=='roundComplete')throw new Error('Only the host can advance after everyone finishes.');
        if(current.gameId==='would-you-rather'){current.questionIndex=(Number(current.questionIndex)+1)%wouldYouRatherQuestions.length;current.votes={};current.status='playing';}
        else if(current.gameId==='trivia-blitz'){
          if(Number(current.questionIndex)>=4){
            current.status='finished';
            const scores=Object.entries(current.scores||{}),highScore=Math.max(0,...scores.map(([,score])=>Number(score)||0)),winners=scores.filter(([,score])=>(Number(score)||0)===highScore);
            current.winner=winners.length===1?winners[0][0]:'';
          } else {current.questionIndex++;current.answers={};current.status='playing';}
        }
        else if(current.gameId==='rock-paper-scissors'){current.choices={};current.round=Number(current.round||1)+1;current.status='playing';}
        else throw new Error('This game has no next-question action.');
        return current;
      }
      if(action==='rps-pick'){
        if(current.gameId!=='rock-paper-scissors'||current.status!=='playing')throw new Error('This round is not accepting choices.');
        if(!['rock','paper','scissors'].includes(data.choice)||current.choices?.[key])throw new Error('Your choice was already submitted.');
        current.choices=current.choices||{};current.choices[key]=data.choice;
        if(Object.keys(current.choices).length>=2){
          const entries=Object.entries(current.choices),[first,second]=entries;
          if(first[1]!==second[1]){
            const beats={rock:'scissors',paper:'rock',scissors:'paper'};
            current.roundWinner=beats[first[1]]===second[1]?first[0]:second[0];
            current.scores[current.roundWinner]=Number(current.scores[current.roundWinner]||0)+1;
          } else current.roundWinner='';
          current.status=Math.max(...Object.values(current.scores))>=2?'finished':'roundComplete';
          if(current.status==='finished')current.winner=Object.keys(current.scores).find(playerId=>current.scores[playerId]>=2);
        }
        return current;
      }
      if(action==='prompt-start'){
        if(current.gameId!=='prompt-party'||!isHost||current.status!=='waiting'||Object.keys(current.players||{}).length<2)throw new Error('The host can start when at least two players have joined.');
        const options=promptPartyQuestions.filter(prompt=>prompt!==current.prompt);
        current.prompt=options[Math.floor(Math.random()*options.length)];current.submissions={};current.status='answering';current.round=Number(current.round||0)+1;return current;
      }
      if(action==='prompt-submit'){
        const text=String(data.text||'').trim().slice(0,160);
        if(current.gameId!=='prompt-party'||current.status!=='answering'||!text||current.submissions?.[key])throw new Error('Enter one answer for this round.');
        current.submissions=current.submissions||{};current.submissions[key]={key:state.user.key,text};
        if(Object.keys(current.submissions).length>=Object.keys(current.players||{}).length)current.status='judging';return current;
      }
      if(action==='prompt-choose'){
        if(current.gameId!=='prompt-party'||!isHost||current.status!=='judging'||!current.submissions?.[data.playerKey])throw new Error('Only the host can choose a submitted answer.');
        current.winner=data.playerKey;current.scores=current.scores||{};current.scores[data.playerKey]=Number(current.scores[data.playerKey]||0)+1;current.status='roundComplete';return current;
      }
      if(action==='prompt-next'){
        if(current.gameId!=='prompt-party'||!isHost||current.status!=='roundComplete')throw new Error('Only the host can start the next round.');
        current.status='waiting';current.submissions={};current.prompt='';current.winner='';return current;
      }
      throw new Error('That move is not available.');
    });
  } catch(error){partyGameError('Could not make that move: '+error.message);}
}
function watchGamesChannel(channelId) { if (state.gameRef && state.gameHandler) state.gameRef.off('value', state.gameHandler); state.gameRef = db.ref('serverGames/' + state.server.code + '/' + safe(channelId) + '/active'); state.gameHandler = snap => renderGamesPanel(snap.val()); state.gameRef.on('value', state.gameHandler); }
function renderPendingMessages() {
  if(!els.jumpToLatest)return;
  els.jumpToLatest.hidden=pendingMessageCount===0;
  if(pendingMessageCount)els.jumpToLatest.textContent='↓ Jump to latest · '+pendingMessageCount+' new message'+(pendingMessageCount===1?'':'s');
}
function resetPendingMessages() {
  pendingMessageCount=0;
  if(els.jumpToLatest)renderPendingMessages();
}
function closeMessageSearch(restoreFocus=false) {
  if(!els.chatSearchPanel)return;
  els.chatSearchPanel.hidden=true;
  els.chatSearchToggle.setAttribute('aria-expanded','false');
  els.chatSearchInput.value='';
  els.chatSearchCount.textContent='Search the latest loaded messages';
  messageSearchResults=[];
  messageSearchIndex=-1;
  els.messages.querySelectorAll('.message').forEach(item=>item.classList.remove('search-match','search-current'));
  if(restoreFocus)els.chatSearchToggle.focus();
}
function openMessageSearch() {
  if(els.messages.hidden)return;
  els.chatSearchPanel.hidden=false;
  els.chatSearchToggle.setAttribute('aria-expanded','true');
  els.chatSearchInput.focus();
}
function focusMessageSearchResult(shouldScroll=true) {
  messageSearchResults.forEach((item,index)=>item.classList.toggle('search-current',index===messageSearchIndex));
  if(messageSearchIndex<0)return;
  els.chatSearchCount.textContent=(messageSearchIndex+1)+' of '+messageSearchResults.length+' matches';
  if(shouldScroll){
    const behavior=window.matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth';
    messageSearchResults[messageSearchIndex].scrollIntoView({block:'nearest',behavior});
  }
}
function updateMessageSearch(resetIndex=true,shouldScroll=true) {
  const previousResult=messageSearchResults[messageSearchIndex];
  const query=els.chatSearchInput.value.trim().toLowerCase();
  els.messages.querySelectorAll('.message').forEach(item=>item.classList.remove('search-match','search-current'));
  if(!query){
    messageSearchResults=[];
    messageSearchIndex=-1;
    els.chatSearchCount.textContent='Search the latest loaded messages';
    return;
  }
  messageSearchResults=[...els.messages.querySelectorAll('.message')].filter(item=>{
    const searchable=[item.querySelector('.message-name')?.textContent,item.querySelector('.message-text')?.textContent,item.querySelector('.reply-preview')?.textContent].join(' ').toLowerCase();
    return searchable.includes(query);
  });
  messageSearchResults.forEach(item=>item.classList.add('search-match'));
  if(!messageSearchResults.length){
    messageSearchIndex=-1;
    els.chatSearchCount.textContent='No matches in loaded messages';
    return;
  }
  if(resetIndex)messageSearchIndex=0;
  else if(previousResult&&messageSearchResults.includes(previousResult))messageSearchIndex=messageSearchResults.indexOf(previousResult);
  else messageSearchIndex=Math.min(Math.max(0,messageSearchIndex),messageSearchResults.length-1);
  focusMessageSearchResult(shouldScroll);
}
function stepMessageSearch(direction) {
  if(!messageSearchResults.length)return;
  messageSearchIndex=(messageSearchIndex+direction+messageSearchResults.length)%messageSearchResults.length;
  focusMessageSearchResult();
}
function setMessageDraftStatus(text) {
  if(!els.messageDraftStatus)return;
  els.messageDraftStatus.textContent=text;
  els.messageDraftStatus.hidden=!text;
}
function messageDraftStorageKey() {
  return 'vusMessageDrafts_'+encodeURIComponent(String(state.user.key));
}
function messageDraftScope() {
  if(state.dmFriend)return 'dm:'+friendConversationId(state.dmFriend.key);
  if(state.server&&state.channel)return 'server:'+state.server.code+':'+state.channel;
  return '';
}
function loadMessageDrafts() {
  if(!state.user)return {};
  if(messageDraftsCache)return messageDraftsCache;
  try {
    const stored=JSON.parse(localStorage.getItem(messageDraftStorageKey())||'{}');
    messageDraftsCache=stored&&typeof stored==='object'&&!Array.isArray(stored)?stored:{};
  } catch(error) {
    console.warn('[Sektor] Could not read message drafts.',error);
    messageDraftsCache={};
  }
  return messageDraftsCache;
}
function saveMessageDrafts(drafts) {
  try {
    localStorage.setItem(messageDraftStorageKey(),JSON.stringify(drafts));
    messageDraftsCache=drafts;
    return true;
  } catch(error) {
    console.error('[Sektor] Could not save a message draft.',error);
    showError('Could not save your draft on this device.');
    return false;
  }
}
function persistCurrentMessageDraft() {
  clearTimeout(messageDraftSaveTimer);
  messageDraftSaveTimer=0;
  if(!state.user||!activeMessageDraftContext)return;
  const drafts=loadMessageDrafts();
  const text=els.messageInput.value;
  const reply=replyTo?{id:String(replyTo.id||''),name:String(replyTo.name||''),text:String(replyTo.text||'')}:null;
  if(!text.trim()&&!reply) {
    if(!Object.prototype.hasOwnProperty.call(drafts,activeMessageDraftContext)) {
      setMessageDraftStatus('');
      return;
    }
    delete drafts[activeMessageDraftContext];
  } else drafts[activeMessageDraftContext]={text,reply,updatedAt:Date.now()};
  if(saveMessageDrafts(drafts))setMessageDraftStatus(text.trim()||reply?'Draft saved on this device':'');
}
function queueCurrentMessageDraft() {
  clearTimeout(messageDraftSaveTimer);
  messageDraftSaveTimer=window.setTimeout(persistCurrentMessageDraft,180);
}
function clearMessageDraft(context,expectedText) {
  if(!context||!state.user)return;
  if(context===activeMessageDraftContext&&expectedText!==undefined&&els.messageInput.value!==expectedText)return;
  const drafts=loadMessageDrafts();
  const existing=drafts[context];
  if(!existing||(expectedText!==undefined&&existing.text!==expectedText))return;
  if(context===activeMessageDraftContext) {
    clearTimeout(messageDraftSaveTimer);
    messageDraftSaveTimer=0;
  }
  delete drafts[context];
  if(saveMessageDrafts(drafts)&&context===activeMessageDraftContext)setMessageDraftStatus('');
}
function restoreCurrentMessageDraft() {
  activeMessageDraftContext=messageDraftScope();
  const draft=loadMessageDrafts()[activeMessageDraftContext];
  els.messageInput.value=draft&&typeof draft.text==='string'?draft.text:'';
  replyTo=draft&&draft.reply&&typeof draft.reply==='object'&&typeof draft.reply.name==='string'
    ?{id:String(draft.reply.id||''),name:draft.reply.name,text:String(draft.reply.text||'')}:null;
  const channel=state.server&&channels().find(item=>item.id===state.channel);
  els.messageInput.placeholder=state.dmFriend?'Message @'+state.dmFriend.username:'Message #'+(channel?.name||'channel');
  if(replyTo)els.messageInput.placeholder='Reply to '+replyTo.name+'…';
  setMessageDraftStatus(draft?'Draft restored on this device':'');
  autosizeMessageInput();
}
window.addEventListener('storage',event=>{
  if(state.user&&event.key===messageDraftStorageKey())messageDraftsCache=null;
});
window.addEventListener('pagehide',persistCurrentMessageDraft);
function selectMessages(channelId) {
  closeMessageSearch();
  resetPendingMessages();
  persistCurrentMessageDraft();
  clearTypingPresenceIfContextChanged();
  updateChannelTypingIndicator();
  if (!channelId || !state.server) {
    activeMessageDraftContext='';
    setMessageDraftStatus('');
    stopNotificationRefresh();
    document.getElementById('notificationPanel').hidden = true;
    els.messages.hidden = false;
    els.messageForm.hidden = true;
    els.gamesPanel.hidden = true;
    els.messages.innerHTML = '<div class="empty-state">Create or select a server to start talking.</div>';
    return;
  }
  if (state.unsubMessages) state.unsubMessages();
  if (state.gameRef && state.gameHandler) state.gameRef.off('value', state.gameHandler);
  state.gameRef = state.gameHandler = null;
  const channel = channels().find(item => item && item.id === channelId);
  if (channel && channel.type === 'games') {
    activeMessageDraftContext='';
    replyTo=null;
    setMessageDraftStatus('');
    stopNotificationRefresh();
    document.getElementById('notificationPanel').hidden = true;
    els.messages.hidden = true;
    els.messageForm.hidden = true;
    els.gamesPanel.hidden = false;
    watchGamesChannel(channelId);
    return;
  }
  if (channel?.type === 'notifications') {
    activeMessageDraftContext='';
    replyTo=null;
    setMessageDraftStatus('');
    els.gamesPanel.hidden = true;
    els.messages.hidden = true;
    els.messageForm.hidden = true;
    document.getElementById('notificationPanel').hidden = false;
    document.getElementById('notificationFeedManager').hidden = !isServerOwner();
    renderNotificationFeedSources();
    startNotificationRefresh();
    return;
  }
  restoreCurrentMessageDraft();
  stopNotificationRefresh();
  document.getElementById('notificationPanel').hidden = true;
  els.gamesPanel.hidden = true;
  els.messages.hidden = false;
  els.messageForm.hidden = false;
  els.messages.innerHTML = '<div class="empty-state">No messages yet. Say hello.</div>';
  if (state.server.localOnly) {
    const key = 'vusMessages_' + state.server.code + '_' + safe(channelId);
    const messages = JSON.parse(localStorage.getItem(key) || '[]').filter(message => message && typeof message === 'object');
    if (messages.length) {
      els.messages.innerHTML = '';
      messages.forEach(renderMessage);
    }
    return;
  }
  const ref = db.ref('serverMessages/' + state.server.code + '/' + safe(channelId)).limitToLast(100);
  const addedHandler = snap => {
    const value = snap.val();
    if (isValidMessage(value)) renderMessage({...value,id:snap.key});
  };
  const changedHandler = snap => {
    const value = snap.val();
    if (isValidMessage(value)) renderMessage({...value,id:snap.key});
  };
  const removedHandler = snap => {
    const item = [...els.messages.querySelectorAll('.message')].find(node => node.dataset.messageId === snap.key);
    if (item) item.remove();
    delete messageCache[snap.key];
    if (!els.messages.querySelector('.message')) els.messages.innerHTML = '<div class="empty-state">No messages yet. Say hello.</div>';
    if(!els.chatSearchPanel.hidden)updateMessageSearch(false,false);
  };
  ref.on('child_added', addedHandler);
  ref.on('child_changed', changedHandler);
  ref.on('child_removed', removedHandler);
  state.unsubMessages = () => {
    ref.off('child_added', addedHandler);
    ref.off('child_changed', changedHandler);
    ref.off('child_removed', removedHandler);
  };
}
function isValidMessage(message) {
  return !!(message && typeof message === 'object' && message.key && message.name &&
    (message.text || message.image || message.audioData || message.fileData));
}
window.addEventListener('storage', event => {
  if (!event.key || !state.server) return;
  if (event.key === channelReadStorageKey()) {
    const previousReadAt = channelReadAt;
    channelReadAt = loadChannelReadState(state.server);
    channels().forEach(channel => {
      if (Number(channelReadAt[channel.id]) > Number(previousReadAt[channel.id] || 0)) setChannelUnread(channel.id, false);
      refreshLocalChannelUnread(channel);
    });
    return;
  }
  const hiddenChannel = channels().find(channel => event.key === hiddenMessagesStorageKey(state.server, channel.id));
  if (hiddenChannel) {
    if (state.channel === hiddenChannel.id) selectMessages(state.channel);
    return;
  }
  if (!state.server.localOnly) return;
  const changedChannel = channels().find(channel => event.key === 'vusMessages_' + state.server.code + '_' + safe(channel.id));
  if (!changedChannel) return;
  if (state.channel === changedChannel.id) selectMessages(state.channel);
  else refreshLocalChannelUnread(changedChannel);
});
function savedMessagesStorageKey() {
  return 'vusSavedMessages_'+encodeURIComponent(String(state.user.key));
}
function loadSavedMessages() {
  if(savedMessagesCache)return savedMessagesCache;
  try {
    const saved=JSON.parse(localStorage.getItem(savedMessagesStorageKey())||'[]');
    savedMessagesCache=Array.isArray(saved)?saved.filter(item=>item&&typeof item.key==='string'):[];
  } catch(error) {
    console.warn('[Sektor] Could not read saved messages.',error);
    savedMessagesCache=[];
  }
  return savedMessagesCache;
}
function saveMessageDescriptor(message) {
  if(!message||!message.id||(!state.dmFriend&&!state.server))return null;
  const isDm=!!state.dmFriend;
  const channel=state.server?channels().find(item=>item.id===state.channel):null;
  const scope=isDm?'dm:'+friendConversationId(state.dmFriend.key):'server:'+state.server.code+':'+state.channel;
  const source=isDm?'DM with '+state.dmFriend.username:(state.server.name||'Server')+' · #'+(channel?.name||state.channel);
  const preview=String(message.text||'').trim()||(message.image?'Image attachment':message.audioData?'Audio attachment':'File attachment');
  return {
    key:scope+':'+message.id,
    messageId:String(message.id),
    sender:String(message.name||'Unknown'),
    source,
    preview:preview.slice(0,1000),
    timestamp:Number(message.ts)||Date.now(),
    savedAt:Date.now()
  };
}
function updateSavedMessageCount() {
  if(!els.savedMessagesCount)return;
  const count=loadSavedMessages().length;
  els.savedMessagesCount.textContent=String(count);
  els.savedMessagesCount.hidden=count===0;
  els.savedMessagesToggle.setAttribute('aria-label','Saved messages on this device ('+count+')');
}
function persistSavedMessages(saved) {
  localStorage.setItem(savedMessagesStorageKey(),JSON.stringify(saved));
  savedMessagesCache=saved;
  updateSavedMessageCount();
}
function updateMessageSaveButtons(savedKey,isSaved) {
  els.messages.querySelectorAll('[data-action="save"]').forEach(button=>{
    if(button.dataset.savedKey!==savedKey)return;
    button.textContent=isSaved?'Saved':'Save';
    button.setAttribute('aria-pressed',String(isSaved));
  });
}
window.addEventListener('storage',event=>{
  if(!state.user||event.key!==savedMessagesStorageKey())return;
  savedMessagesCache=null;
  const savedKeys=new Set(loadSavedMessages().map(item=>item.key));
  els.messages.querySelectorAll('[data-action="save"]').forEach(button=>{
    const isSaved=savedKeys.has(button.dataset.savedKey);
    button.textContent=isSaved?'Saved':'Save';
    button.setAttribute('aria-pressed',String(isSaved));
  });
  updateSavedMessageCount();
});
function toggleSavedMessage(message,button) {
  const descriptor=saveMessageDescriptor(message);
  if(!descriptor) {
    showError('Could not save this message.');
    return;
  }
  const saved=loadSavedMessages();
  const existing=saved.some(item=>item.key===descriptor.key);
  try {
    persistSavedMessages(existing?saved.filter(item=>item.key!==descriptor.key):[...saved,descriptor]);
    updateMessageSaveButtons(descriptor.key,!existing);
    if(button)button.title=existing?'Save on this device':'Saved on this device';
  } catch(error) {
    console.error('[Sektor] Could not save this message on this device.',error);
    showError('Could not save this message on this device.');
  }
}
function renderSavedMessages() {
  const saved=[...loadSavedMessages()].reverse();
  els.modalTitle.textContent='Saved messages';
  els.modalBody.innerHTML=saved.length
    ? '<p class="saved-messages-note">Saved on this device only.</p><div class="saved-message-list">'+saved.map(item=>{
      const savedAt=Number(item.savedAt)?new Date(Number(item.savedAt)).toLocaleString():'';
      const messageAt=Number(item.timestamp)?new Date(Number(item.timestamp)).toLocaleString():'';
      return '<article class="saved-message-row"><div><strong>'+esc(item.sender)+' · '+esc(item.source)+'</strong><small>'+esc(messageAt)+' · Saved '+esc(savedAt)+'</small><p>'+esc(item.preview)+'</p></div><button class="modal-secondary" type="button" data-remove-saved="'+esc(item.key)+'">Remove</button></article>';
    }).join('')+'</div>'
    : '<div class="saved-messages-note">No saved messages yet. Use Save on a message to keep it here.</div>';
  els.modal.hidden=false;
  els.modalBody.querySelectorAll('[data-remove-saved]').forEach(button=>button.onclick=()=>{
    const savedKey=button.dataset.removeSaved;
    try {
      persistSavedMessages(loadSavedMessages().filter(item=>item.key!==savedKey));
      updateMessageSaveButtons(savedKey,false);
      renderSavedMessages();
    } catch(error) {
      console.error('[Sektor] Could not remove this saved message.',error);
      showError('Could not remove this saved message.');
    }
  });
}
function openSavedMessages() {
  renderSavedMessages();
  els.modalClose.focus();
}
function renderMessage(message) {
  if (!isValidMessage(message)) return;
  const existing = [...els.messages.querySelectorAll('.message')].find(node => node.dataset.messageId === message.id);
  if (loadHiddenMessageIds().includes(message.id)) {
    if (existing) existing.remove();
    if (!els.messages.querySelector('.message')) els.messages.innerHTML = '<div class="empty-state">No messages yet. Say hello.</div>';
    if(!els.chatSearchPanel.hidden)updateMessageSearch(false,false);
    return;
  }
  const wasAtBottom = els.messages.scrollHeight - els.messages.scrollTop - els.messages.clientHeight < 40;
  const empty = els.messages.querySelector('.empty-state');
  if (empty) empty.remove();
  const item = document.createElement('article');
  item.className = 'message';
  item.dataset.messageId = message.id || '';
  messageCache[message.id] = message;
  const image = message.image ? '<img class="message-image" src="' + esc(message.image) + '" alt="Image shared by ' + esc(message.name) + '">' : '';
  const fileData = typeof message.fileData === 'string' && /^data:[^,]+;base64,/.test(message.fileData) ? message.fileData : '';
  const playableVideo = fileData && isSupportedVideo(message.fileType, message.fileName);
  const video = playableVideo ? '<video class="message-video" controls playsinline preload="metadata" src="' + esc(fileData) + '" aria-label="Video shared by ' + esc(message.name) + '"></video>' : '';
  const file = fileData && !playableVideo ? '<a class="message-file" href="' + esc(fileData) + '" download="' + esc(message.fileName || 'attachment') + '">Download ' + esc(message.fileName || 'attachment') + '</a>' : '';
  const replyText=message.replyTo?'Replying to '+esc(message.replyTo.name)+': '+esc(String(message.replyTo.text||'').trim()||'Attachment'):'';
  const reply=message.replyTo?(message.replyTo.id
    ?'<button class="reply-preview" type="button" data-reply-id="'+esc(message.replyTo.id)+'" title="Jump to original message">'+replyText+'</button>'
    :'<div class="reply-preview">'+replyText+'</div>'):'';
  const reactions = Object.entries(message.reactions || {}).map(([emoji, users]) => '<button class="reaction' + (users && users[state.user.key] ? ' active' : '') + '" data-emoji="' + esc(emoji) + '">' + esc(emoji) + ' ' + Object.keys(users || {}).length + '</button>').join('');
  const rank = rankForMember(message.key, message.name);
  const rankColor=rank&&typeof rank.color==='string'&&/^#[0-9a-f]{6}$/i.test(rank.color)?rank.color:'#9aa5b4';
  const rankEmoji=rank?.boostEmoji
    ?(/^data:image\//i.test(rank.boostEmoji)?'<span class="server-rank-emoji server-rank-emoji-image"><img src="'+esc(rank.boostEmoji)+'" alt=""></span>':'<span class="server-rank-emoji">'+esc(rank.boostEmoji)+'</span>')
    :'';
  const rankBadge = rank ? '<span class="rank-badge" style="--rank-color:' + rankColor + '">' + esc(rank.name) + rankEmoji + '</span>' : '';
  const messageDate=new Date(message.ts||Date.now());
  const copyAction=String(message.text||'').trim()?'<button data-action="copy" type="button">Copy</button>':'';
  const savedDescriptor=saveMessageDescriptor(message);
  const isSaved=!!savedDescriptor&&loadSavedMessages().some(saved=>saved.key===savedDescriptor.key);
  const saveAction='<button data-action="save" data-saved-key="'+esc(savedDescriptor?.key||'')+'" type="button" aria-pressed="'+String(isSaved)+'" title="'+(isSaved?'Saved on this device':'Save on this device')+'">'+(isSaved?'Saved':'Save')+'</button>';
  const ownMessage = String(message.key) === String(state.user.key);
  const messageTags = ownMessage
    ? {...(message.serverTags || {}),...(state.user.serverTags || {})}
    : message.serverTags && typeof message.serverTags === 'object' ? message.serverTags : {};
  const currentServerTag = state.server ? normalizeServerTag(messageTags[safe(state.server.code)]) : null;
  const serverTagBadges = Object.values(messageTags).map(storedTag => {
    const tag = normalizeServerTag(storedTag);
    if (!tag) return '';
    const serverName = storedTag && typeof storedTag.serverName === 'string' ? storedTag.serverName : 'server';
    const image = tag.image ? '<img class="server-tag-icon server-tag-icon-' + tag.imageShape + '" src="' + tag.image + '" alt="">' : '';
    return '<span class="server-tag-badge server-tag-style-' + tag.style + ' server-tag-shape-' + tag.shape + '" style="--server-tag-text:' + tag.textColor + ';--server-tag-bg:' + tag.backgroundColor + ';--server-tag-border:' + tag.borderColor + '" title="From ' + esc(serverName) + '">' + image + (tag.emoji ? esc(tag.emoji) + ' ' : '') + esc(tag.name) + '</span>';
  }).join('');
  const canModerateMessages=hasServerPermission('manageMessages');
  item.innerHTML = avatarMarkup({name:message.name,avatar:message.avatar}, 'message-avatar') + '<div class="message-content"><div class="message-head"><span class="message-name">' + esc(message.name) + '</span>' + rankBadge + serverTagBadges + '<span class="message-time" title="' + esc(messageDate.toLocaleString()) + '">' + messageDate.toLocaleTimeString([], {hour:'numeric',minute:'2-digit'}) + (message.edited ? ' · edited' : '') + '</span></div>' + reply + '<div class="message-text">' + esc(message.text) + '</div>' + image + video + file + '<div class="reaction-list">' + reactions + '</div><div class="message-actions"><button data-action="react">☺ React</button><button data-action="reply">↩ Reply</button>' + copyAction + saveAction + (ownMessage ? '<button data-action="edit">Edit</button>' : '') + (ownMessage||canModerateMessages ? '<button data-action="delete">Delete</button>' : '<button data-action="hide">Hide</button>') + '</div></div>';
  const nameElement=item.querySelector('.message-name');
  attachProfileTrigger(nameElement,message.key,{name:message.name,avatar:message.avatar,bio:message.bio});
  applyEquippedChatName(nameElement,message.key);
  if (rank&&nameElement) {nameElement.classList.add('message-name-role');nameElement.style.setProperty('--rank-color',rankColor);}
  if (currentServerTag && nameElement) {
    nameElement.dataset.serverNameStyle = currentServerTag.usernameStyle;
    nameElement.style.setProperty('--server-username-a', currentServerTag.usernameColorA);
    nameElement.style.setProperty('--server-username-b', currentServerTag.usernameColorB);
  }
  const style=normalizeMessageStyle(message.messageStyle);
  const messageContent=item.querySelector('.message-content');
  const messageText=item.querySelector('.message-text');
  messageContent.dataset.textEffect=style.effect;
  messageContent.dataset.bubbleStyle=style.bubbleStyle;
  messageContent.dataset.bubbleShape=style.bubbleShape;
  messageContent.style.setProperty('--message-color-a',style.colorA);
  messageContent.style.setProperty('--message-color-b',style.colorB);
  messageContent.style.setProperty('--message-bubble-a',style.bubbleColorA);
  messageContent.style.setProperty('--message-bubble-b',style.bubbleColorB);
  messageContent.style.setProperty('--message-bubble-border',style.bubbleBorder);
  messageContent.style.setProperty('--message-bubble-opacity',style.bubbleOpacity+'%');
  if (messageText) {
    messageText.dataset.textEffect=style.effect;
    messageText.dataset.messageFont=style.font;
    messageText.style.setProperty('--message-color-a',style.colorA);
    messageText.style.setProperty('--message-color-b',style.colorB);
  }
  const escapedUsername = String(state.user.username).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (state.server && !existing && !ownMessage && !pingedMessages.has(message.id) && new RegExp('(^|\\s)(?::@|@)\\(?' + escapedUsername + '\\)?(?=$|\\s|[,.!?])', 'i').test(message.text || '')) {
    pingedMessages.add(message.id);
    playMentionPing();
  }
  const inviteCode = serverInviteCode(message.text);
  if (inviteCode) {
    const invite = document.createElement('div');
    invite.className = 'server-invite-loading';
    invite.textContent = 'Loading server invite…';
    item.querySelector('.message-text').replaceWith(invite);
    hydrateServerInvite(invite, inviteCode);
  }
  item.querySelectorAll('.reaction').forEach(button => button.onclick = () => toggleReaction(message, button.dataset.emoji));
  item.querySelector('[data-action="react"]').onclick = event => openReactionPicker(event, item, message);
  item.querySelector('[data-action="reply"]').onclick = () => startReply(message);
  item.querySelector('[data-reply-id]')?.addEventListener('click',event=>jumpToReply(event.currentTarget.dataset.replyId,event.currentTarget));
  item.querySelector('[data-action="save"]').onclick = event => toggleSavedMessage(message,event.currentTarget);
  const copyButton=item.querySelector('[data-action="copy"]');
  if(copyButton)copyButton.onclick=()=>copyMessageText(message,copyButton);
  const editButton = item.querySelector('[data-action="edit"]');
  if (editButton) editButton.onclick = () => startEdit(item, message);
  const deleteButton = item.querySelector('[data-action="delete"]');
  if (deleteButton) deleteButton.onclick = () => deleteMessage(item, message);
  const hideButton = item.querySelector('[data-action="hide"]');
  if (state.dmFriend) hideButton?.remove();
  else if (hideButton) hideButton.onclick = () => hideMessage(item, message);
  if (existing) existing.replaceWith(item);
  else els.messages.appendChild(item);
  if (!existing && wasAtBottom) {
    els.messages.scrollTop = els.messages.scrollHeight;
    resetPendingMessages();
  } else if (!existing) {
    pendingMessageCount+=1;
    renderPendingMessages();
  }
  if(!els.chatSearchPanel.hidden)updateMessageSearch(false,false);
}
async function copyMessageText(message,button) {
  try{
    await copyTextToClipboard(String(message.text||''));
    if(button.isConnected)button.textContent='Copied';
    setTimeout(()=>{if(button.isConnected)button.textContent='Copy';},1500);
  }catch(error){
    console.error('[Sektor] Could not copy message text.',error);
    if(button.isConnected)button.textContent='Copy failed';
  }
}
function hideMessage(item, message) {
  if (!state.server || String(message.key) === String(state.user.key) || !message.id) return;
  try {
    const key = hiddenMessagesStorageKey();
    const hiddenIds = loadHiddenMessageIds();
    if (!hiddenIds.includes(message.id)) localStorage.setItem(key, JSON.stringify([...hiddenIds, message.id]));
    item.remove();
    if (!els.messages.querySelector('.message')) els.messages.innerHTML = '<div class="empty-state">No messages yet. Say hello.</div>';
    if(!els.chatSearchPanel.hidden)updateMessageSearch(false,false);
  } catch (error) {
    showError('Could not hide that message on this device.');
  }
}
function openReactionPicker(event, item, message) {
  event.stopPropagation();
  document.querySelectorAll('.reaction-picker').forEach(picker=>picker.remove());
  const picker=document.createElement('div');
  picker.className='reaction-picker';
  [...REACTION_EMOJIS,...availableCustomEmojis()].forEach(emoji=>{
    const button=document.createElement('button');
    button.type='button';
    if(/^data:image\//i.test(emoji)){
      const image=document.createElement('img');
      image.src=emoji;
      image.alt='';
      button.appendChild(image);
    }else button.textContent=emoji;
    button.title='React '+emoji;
    button.onclick=async pickerEvent=>{
      pickerEvent.stopPropagation();
      picker.remove();
      await toggleReaction(message,emoji);
    };
    picker.appendChild(button);
  });
  item.style.position='relative';
  item.appendChild(picker);
  picker.style.left='48px';
  picker.style.bottom='32px';
}
function startReply(message) { replyTo = {id:message.id || '', name:message.name, text:message.text}; els.messageInput.placeholder = 'Reply to ' + message.name + '…'; persistCurrentMessageDraft(); els.messageInput.focus(); }
function showReplyJumpNotice(message) {
  let notice=els.messages.querySelector('.reply-jump-notice');
  if(!notice) {
    notice=document.createElement('div');
    notice.className='reply-jump-notice';
    notice.setAttribute('role','status');
    els.messages.prepend(notice);
  }
  notice.textContent=message;
  clearTimeout(notice.dismissTimer);
  notice.dismissTimer=window.setTimeout(()=>notice.remove(),3500);
}
async function jumpToReply(messageId,button) {
  const id=String(messageId||'');
  if(!id)return;
  const server=state.server;
  const channel=state.channel;
  const friendKey=state.dmFriend?.key||'';
  let target=[...els.messages.querySelectorAll('.message')].find(item=>item.dataset.messageId===id);
  if(!target) {
    try {
      let value=null;
      if(state.dmFriend) {
        const snapshot=await db.ref('dms/'+friendConversationId(friendKey)+'/messages/'+id).get();
        value=snapshot.val();
      } else if(server?.localOnly) {
        const messages=JSON.parse(localStorage.getItem('vusMessages_'+server.code+'_'+safe(channel))||'[]');
        value=messages.find(message=>String(message.id)===id)||null;
      } else if(server) {
        const snapshot=await db.ref('serverMessages/'+server.code+'/'+safe(channel)+'/'+id).get();
        value=snapshot.val();
      }
      if(state.server?.code!==server?.code||state.channel!==channel||(state.dmFriend?.key||'')!==friendKey)return;
      if(value)renderMessage({...value,id,key:value.key||value.fromAccountKey||value.senderKey});
    } catch(error) {
      console.error('[Sektor] Could not load the original reply message.',error);
      showReplyJumpNotice('Could not load the original message.');
      return;
    }
    target=[...els.messages.querySelectorAll('.message')].find(item=>item.dataset.messageId===id);
  }
  if(!target) {
    showReplyJumpNotice('The original message is no longer available.');
    return;
  }
  const behavior=window.matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth';
  target.scrollIntoView({block:'center',behavior});
  target.tabIndex=-1;
  target.focus({preventScroll:true});
  target.classList.add('reply-target-flash');
  window.setTimeout(()=>target.classList.remove('reply-target-flash'),1800);
  if(button)button.title='Jumped to original message';
}
function messageRef(message, server = state.server, channelId = state.channel) { return db.ref('serverMessages/' + server.code + '/' + safe(channelId) + '/' + message.id); }
async function saveMessage(message, updates) {
  if (state.dmFriend) {
    const friendKey=state.dmFriend.key;
    await db.ref('dms/'+friendConversationId(friendKey)+'/messages/'+message.id).update(updates);
    Object.assign(message,updates);
    if (state.dmFriend?.key===friendKey) renderMessage(message);
    return;
  }
  const server = state.server;
  const channelId = state.channel;
  if (server.localOnly) {
    const key = 'vusMessages_' + server.code + '_' + safe(channelId);
    const messages = JSON.parse(localStorage.getItem(key) || '[]').map(item => item.id === message.id ? {...item,...updates} : item);
    localStorage.setItem(key, JSON.stringify(messages));
  } else if (message.id) {
    await messageRef(message, server, channelId).update(updates);
  }
  Object.assign(message, updates);
  if (state.server === server && state.channel === channelId) renderMessage(message);
}
async function deleteMessage(item, message) {
  if (state.dmFriend) {
    if (String(message.key)!==String(state.user.key)||!message.id) return;
    const friendKey=state.dmFriend.key;
    try {
      await db.ref('dms/'+friendConversationId(friendKey)+'/messages/'+message.id).remove();
      delete messageCache[message.id];
      if (state.dmFriend?.key===friendKey) {
        item.remove();
        if (!els.messages.querySelector('.message')) els.messages.innerHTML='<div class="empty-state">No messages yet. Say hello.</div>';
      }
    } catch(error) { els.channelTopic.textContent='Could not delete private message: '+(error.message||'check your connection'); }
    return;
  }
  if (!state.server || (String(message.key) !== String(state.user.key)&&!hasServerPermission('manageMessages')) || !message.id) return;
  const server = state.server;
  const channelId = state.channel;
  try {
    if (server.localOnly) {
      const key = 'vusMessages_' + server.code + '_' + safe(channelId);
      const messages = JSON.parse(localStorage.getItem(key) || '[]').filter(saved => saved.id !== message.id);
      localStorage.setItem(key, JSON.stringify(messages));
    } else {
      await messageRef(message, server, channelId).remove();
    }
    delete messageCache[message.id];
    if (state.server === server && state.channel === channelId) selectMessages(channelId);
  } catch (error) {
    showError('Could not delete that message.');
  }
}
async function toggleReaction(message, emoji) { if (!message.id) { showError('This message is still loading. Try again.'); return; } const reactions = {...(message.reactions || {})}; const users = {...(reactions[emoji] || {})}; if (users[state.user.key]) delete users[state.user.key]; else users[state.user.key] = true; if (Object.keys(users).length) reactions[emoji] = users; else delete reactions[emoji]; try { await saveMessage(message, {reactions}); } catch (error) { showError('Could not update reaction.'); } }
function startEdit(item, message) { const text = item.querySelector('.message-text'); const original = message.text; const input = document.createElement('textarea'); input.className = 'edit-input'; input.value = original; input.rows = 2; text.replaceWith(input); input.focus(); input.onkeydown = async event => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); const value = input.value.trim(); if (value) await saveMessage(message, {text:value, edited:true}); } if (event.key === 'Escape') selectMessages(state.channel); }; }
function autosizeMessageInput() {
  const input=els.messageInput;
  if (!input) return;
  const maxHeight=Math.max(44,Math.min(220,window.innerHeight*.32));
  input.style.height='auto';
  const contentHeight=input.scrollHeight;
  input.style.height=Math.max(44,Math.min(contentHeight,maxHeight))+'px';
  input.style.overflowY=contentHeight>maxHeight?'auto':'hidden';
  if (contentHeight>maxHeight) input.scrollTop=input.scrollHeight;
}
function mentionMatches() {
  if (!state.server) {els.mentionSuggestions.hidden=true;return;}
  const value=els.messageInput.value;
  if (value.startsWith('/')&&!/\s/.test(value)) {
    const commands=[
      {name:'/vote',hint:'Create a vote with 2–5 choices',insert:'/vote'},
      {name:'/timeout',hint:'Choose a duration, then a member',insert:'/timeout '},
      {name:'/untimeout',hint:'Remove a member timeout',insert:'/untimeout '},
      {name:'/ban',hint:'Ban a member from this server',insert:'/ban '},
      {name:'/unban',hint:'Restore a banned member',insert:'/unban '}
    ].filter(command=>command.name!=='/vote'||(isServerOwner()&&channels().find(channel=>channel.id===state.channel)?.type!=='announcement'))
      .filter(command=>command.name.startsWith(value.toLowerCase()));
    els.mentionSuggestions.replaceChildren();
    commands.forEach(command=>{
      const option=document.createElement('button');
      option.type='button';option.className='mention-option command-option';
      const name=document.createElement('span');name.textContent=command.name;
      const hint=document.createElement('small');hint.className='mention-status';hint.textContent=command.hint;
      option.append(name,hint);
      option.onclick=()=>{
        els.mentionSuggestions.hidden=true;
        if (command.name==='/vote') {
          els.messageInput.value='/vote ';
          els.messageInput.placeholder='Type question and choices here: /vote Question? :: Option 1 | Option 2';
          els.messageInput.focus();
          mentionMatches();
          return;
        }
        els.messageInput.value=command.insert;
        els.messageInput.focus();
        mentionMatches();
      };
      els.mentionSuggestions.appendChild(option);
    });
    els.mentionSuggestions.hidden=!commands.length;
    return;
  }
  const commandMatch=value.match(/^\/(timeout\s+\d+\s*[smhd]?(?:\s+\d+\s*[smhd]?)?|untimeout|ban|unban)\s+(@?)([a-zA-Z0-9_]*)$/i);
  const timeoutInput=value.match(/^\/timeout(?:\s+(.*))?$/i);
  if (timeoutInput&&!commandMatch) {
    const typedDuration=(timeoutInput[1]||'').trim().toLowerCase();
    const durations=[
      {value:'1m',hint:'1 minute'},
      {value:'10m',hint:'10 minutes'},
      {value:'1h',hint:'1 hour'},
      {value:'1h 1m',hint:'1 hour, 1 minute'},
      {value:'1d',hint:'1 day'}
    ].filter(duration=>!typedDuration||duration.value.startsWith(typedDuration));
    els.mentionSuggestions.replaceChildren();
    durations.forEach(duration=>{
      const option=document.createElement('button');
      option.type='button';option.className='mention-option command-option';
      const name=document.createElement('span');name.textContent=duration.value;
      const hint=document.createElement('small');hint.className='mention-status';hint.textContent=duration.hint;
      option.append(name,hint);
      option.onclick=()=>{
        els.messageInput.value='/timeout '+duration.value+' ';
        els.messageInput.focus();
        mentionMatches();
      };
      els.mentionSuggestions.appendChild(option);
    });
    els.mentionSuggestions.hidden=!durations.length;
    els.messageInput.placeholder='Choose a duration, then type a member name';
    return;
  }
  if (/^\/vote(?:\s|$)/i.test(value)) {
    els.mentionSuggestions.replaceChildren();
    if (isServerOwner()&&channels().find(channel=>channel.id===state.channel)?.type!=='announcement') {
      const guidance=document.createElement('div');
      guidance.className='mention-option command-help';
      const title=document.createElement('strong');title.textContent='Type your vote in this message box';
      const example=document.createElement('small');example.textContent='Example: /vote Best map? :: Cobra | Forest';
      guidance.append(title,example);
      els.mentionSuggestions.appendChild(guidance);
      els.messageInput.placeholder='Type question and choices here: /vote Question? :: Option 1 | Option 2';
      els.mentionSuggestions.hidden=false;
    } else els.mentionSuggestions.hidden=true;
    return;
  }
  const mentionMatch=value.match(/(^|\s)(:@\(|@\(|:@|@)([a-zA-Z0-9_]*)$/);
  if (!commandMatch&&!mentionMatch) {els.mentionSuggestions.hidden=true;return;}
  const query=(commandMatch?commandMatch[3]:mentionMatch[3]).toLowerCase();
  const candidates=Object.values(state.serverMembers||{});
  if (commandMatch&&commandMatch[1].toLowerCase()==='unban') {
    Object.entries(state.server.bans||{}).forEach(([key,ban])=>candidates.push({...ban,key,online:false}));
  }
  const members=[...new Map(candidates
    .filter(member=>String(member.name||'').toLowerCase().startsWith(query))
    .map(member=>[member.key,member])).values()]
    .sort((first,second)=>Number(!!second.online)-Number(!!first.online)||String(first.name||'').localeCompare(String(second.name||'')))
    .slice(0,8);
  els.mentionSuggestions.innerHTML='';
  members.forEach(member=>{
    const option=document.createElement('button');
    option.type='button';option.className='mention-option';
    const name=document.createElement('span');
    name.textContent=(commandMatch?commandMatch[2]:mentionMatch[2])+member.name;
    const status=document.createElement('small');
    status.className='mention-status '+(member.online?'is-online':'is-offline');
    status.textContent=member.online?'Online':'Offline';
    option.append(name,status);
    option.onclick=()=>{
      const start=commandMatch?value.length-commandMatch[3].length-commandMatch[2].length:mentionMatch.index+mentionMatch[1].length;
      const prefix=commandMatch?commandMatch[2]:mentionMatch[2];
      const closing=!commandMatch&&mentionMatch[2].includes('(')?')':'';
      els.messageInput.value=value.slice(0,start)+prefix+member.name+closing+' ';
      els.mentionSuggestions.hidden=true;els.messageInput.focus();
    };
    els.mentionSuggestions.appendChild(option);
  });
  els.mentionSuggestions.hidden=!members.length;
}
function showModerationNotice(message) {
  const serverCode=state.server?.code;
  const channel=channels().find(item=>item.id===state.channel);
  els.channelTopic.textContent=message;
  clearTimeout(state.moderationNoticeTimer);
  state.moderationNoticeTimer=window.setTimeout(()=>{
    if (state.server?.code===serverCode&&state.activeView==='server') els.channelTopic.textContent=channel?.topic||'';
  },5000);
}
function activeTimeoutForCurrentUser() {
  const record=state.server?.timeouts?.[state.user?.key];
  return record&&Number(record.expiresAt)>Date.now()?record:null;
}
function refreshMessageTimeoutState() {
  clearTimeout(state.moderationTimer);
  const timeout=activeTimeoutForCurrentUser();
  const controls=els.messageForm.querySelectorAll('input,button');
  controls.forEach(control=>{control.disabled=!!timeout;});
  if (timeout) {
    els.messageInput.placeholder='Timed out until '+new Date(timeout.expiresAt).toLocaleString();
    state.moderationTimer=window.setTimeout(refreshMessageTimeoutState,Math.min(timeout.expiresAt-Date.now(),2147480000));
  } else {
    const channel=channels().find(item=>item.id===state.channel);
    els.messageInput.placeholder=channel?.type==='announcement'?'Only staff can post here':'Message #'+(channel?.name||'channel');
  }
}
function parseTimeoutDuration(value) {
  const text=String(value||'').trim().toLowerCase();
  const units={s:1000,m:60000,h:3600000,d:86400000};
  let duration=0;
  if (/^\d+$/.test(text)) duration=Number(text)*units.m;
  else {
    const segments=[...text.matchAll(/(\d+)\s*([smhd])/g)];
    const remainder=text.replace(/(\d+)\s*([smhd])/g,'').replace(/\s/g,'');
    if (!segments.length||remainder) return null;
    const usedUnits=new Set();
    for (const segment of segments) {
      const unit=segment[2];
      const amount=Number(segment[1]);
      if (!amount||usedUnits.has(unit)) return null;
      usedUnits.add(unit);
      duration+=amount*units[unit];
    }
  }
  return duration>0&&duration<=30*86400000?duration:null;
}
async function runModerationCommand(text) {
  const timeoutMatch=text.match(/^\/timeout\s+(.+?)\s+@?([a-zA-Z0-9_]+)$/i);
  const untimeoutMatch=text.match(/^\/untimeout\s+@?([a-zA-Z0-9_]+)$/i);
  const banMatch=text.match(/^\/ban\s+@?([a-zA-Z0-9_]+)$/i);
  const unbanMatch=text.match(/^\/unban\s+@?([a-zA-Z0-9_]+)$/i);
  const command=(text.match(/^\/(\S+)/)||[])[1]?.toLowerCase();
  if (['timeout','untimeout'].includes(command)&&!hasServerPermission('manageMessages')) {
    showModerationNotice('You need message-moderation permission to use /timeout and /untimeout.');return;
  }
  if (['ban','unban'].includes(command)&&!hasServerPermission('manageServer')) {
    showModerationNotice('You need server-management permission to use /ban and /unban.');return;
  }
  if (timeoutMatch) {
    const duration=parseTimeoutDuration(timeoutMatch[1]);
    if (!duration) {showModerationNotice('Use /timeout (time) (name), up to 30 days.');return;}
  }
  if (!timeoutMatch&&!untimeoutMatch&&!banMatch&&!unbanMatch) {
    const usage={timeout:'Use /timeout (time) (name), for example /timeout 10m Alex.',untimeout:'Use /untimeout (name), for example /untimeout Alex.',ban:'Use /ban (name), for example /ban Alex.',unban:'Use /unban (name), for example /unban Alex.'};
    showModerationNotice(usage[command]||'Use /timeout, /untimeout, /ban, or /unban.');return;
  }
  const removingTimeout=!!untimeoutMatch;
  const removingBan=!!unbanMatch;
  const memberName=(timeoutMatch&&timeoutMatch[2])||(untimeoutMatch&&untimeoutMatch[1])||(banMatch&&banMatch[1])||(unbanMatch&&unbanMatch[1]);
  let target;
  if (removingTimeout||removingBan) {
    const records=state.server[removingTimeout?'timeouts':'bans']||{};
    const match=Object.entries(records).find(([,record])=>String(record?.name||'').toLowerCase()===memberName.toLowerCase());
    if (match) target={key:match[0],...match[1]};
  } else {
    target=Object.values(state.serverMembers||{}).find(member=>String(member.name||'').toLowerCase()===memberName.toLowerCase());
  }
  if (!target) {showModerationNotice((removingTimeout?'No timeout found for ':removingBan?'No ban found for ':'No server member named ')+memberName+'.');return;}
  if (target.key===state.user.key) {showModerationNotice('You cannot moderate yourself.');return;}
  if (target.key===state.server.ownerKey) {showModerationNotice('The server owner cannot be moderated.');return;}
  const server=state.server;
  if (removingTimeout||removingBan) {
    const field=removingTimeout?'timeouts':'bans';
    try {
      if (server.localOnly) {
        delete server[field]?.[target.key];
        saveLocalServers(localServers().map(item=>item.code===server.code?server:item));
      } else await db.ref('serverMeta/'+server.code+'/'+field+'/'+target.key).remove();
      if (removingTimeout) refreshMessageTimeoutState();
      showModerationNotice('@'+target.name+(removingTimeout?' is no longer timed out.':' was unbanned.'));
    } catch (error) {showModerationNotice('Could not '+(removingTimeout?'remove that timeout.':'unban that member.'));}
    return;
  }
  if (timeoutMatch) {
    const duration=parseTimeoutDuration(timeoutMatch[1]);
    const timeout={key:target.key,name:target.name,byKey:state.user.key,byName:state.user.username,expiresAt:Date.now()+duration};
    try {
      if (server.localOnly) {
        server.timeouts=server.timeouts||{};server.timeouts[target.key]=timeout;
        saveLocalServers(localServers().map(item=>item.code===server.code?server:item));
      } else await db.ref('serverMeta/'+server.code+'/timeouts/'+target.key).set(timeout);
      showModerationNotice('@'+target.name+' timed out for '+timeoutMatch[1]+'.');
    } catch (error) {showModerationNotice('Could not apply that timeout.');}
    return;
  }
  const ban={key:target.key,name:target.name,byKey:state.user.key,byName:state.user.username,at:Date.now()};
  try {
    if (server.localOnly) {
      server.bans=server.bans||{};server.bans[target.key]=ban;
      delete server.members?.[target.key];
      saveLocalServers(localServers().map(item=>item.code===server.code?server:item));
      renderMembers(state.serverPresence);
    } else {
      const updates={};
      updates['serverMeta/'+server.code+'/bans/'+target.key]=ban;
      updates['serverMeta/'+server.code+'/members/'+target.key]=null;
      updates['serverPresence/'+server.code+'/'+target.key]=null;
      await db.ref().update(updates);
    }
    showModerationNotice('@'+target.name+' was banned from the server.');
  } catch (error) {showModerationNotice('Could not ban that member.');}
}
async function runServerCommand(text) {
  const voteMatch=text.match(/^\/vote\s+(.+)$/i);
  if (/^\/vote(?:\s|$)/i.test(text)&&!isServerOwner()) {
    showModerationNotice('Only the server owner can create a poll.');return;
  }
  if (/^\/vote(?:\s|$)/i.test(text)&&channels().find(channel=>channel.id===state.channel)?.type==='announcement') {
    showModerationNotice('Polls cannot be created in announcement channels.');return;
  }
  if (/^\/vote(?:\s|$)/i.test(text)&&!voteMatch) {
    showModerationNotice('Click Poll to create a vote, or use /vote Option 1 | Option 2.');return;
  }
  if (voteMatch) {
    const sections=voteMatch[1].split('::');
    const question=sections.length===2?sections[0].trim():'Community vote';
    const options=(sections.length===2?sections[1]:sections[0]).split('|').map(option=>option.trim());
    if (sections.length>2||!question||question.length>120||options.length<2||options.length>5||options.some(option=>!option||option.length>100)) {
      showModerationNotice('Use Poll, /vote Option 1 | Option 2, or /vote Question? :: Option 1 | Option 2.');return;
    }
    await startServerPoll(question,options);
    return;
  }
  if (!/^\/nuke(?:\s|$)/i.test(text)) return false;
  if (!/^\/nuke$/i.test(text)) {showModerationNotice('Use /nuke with no extra text.');return;}
  if (!isServerOwner()&&!isGlobalOwner()) {showModerationNotice('Only the global or server owner can use /nuke.');return;}
  const server=state.server;
  const id=Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,8);
  const unlockedAt=Date.now();
  const glassTheme={unlocked:true,unlockedAt,expiresAt:unlockedAt+60000,unlockedBy:state.user.key};
  const nukeEvent={id,at:Date.now(),byName:state.user.username};
  const previousGlassTheme=server.glassTheme;
  const previousNukeEvent=server.nukeEvent;
  server.glassTheme=glassTheme;
  server.nukeEvent=nukeEvent;
  handleSharedServerEffects(server);
  try {
    if (server.localOnly) {
      saveLocalServers(localServers().map(item=>item.code===server.code?server:item));
    } else await db.ref('serverMeta/'+server.code).update({glassTheme,nukeEvent});
    showModerationNotice('The server was nuked. Glass theme unlocked for everyone.');
  } catch (error) {
    server.glassTheme=previousGlassTheme;
    server.nukeEvent=previousNukeEvent;
    applyProfileTheme();
    showModerationNotice('The blast played, but could not sync to everyone.');
  }
  return true;
}
async function startServerPoll(question,options) {
  const server=state.server;
  if (!server||!isServerOwner()||channels().find(channel=>channel.id===state.channel)?.type==='announcement'||!question||question.length>120||options.length<2||options.length>5||options.some(option=>!option||option.length>100)) return false;
  const poll={id:Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,8),question,options,votes:{},createdByKey:state.user.key,createdByName:state.user.username,createdAt:Date.now()};
  try {
    if (server.localOnly) {
      server.activePoll=poll;
      saveLocalServers(localServers().map(item=>item.code===server.code?server:item));
      renderServer();
    } else await db.ref('serverMeta/'+server.code+'/activePoll').set(poll);
    showModerationNotice('Vote started.');
    return true;
  } catch (error) {
    showModerationNotice('Could not start that vote.');
    return false;
  }
}
function openPollCreator() {
  if (!state.server||state.dmFriend||!isServerOwner()||channels().find(channel=>channel.id===state.channel)?.type==='announcement') return;
  els.modalTitle.textContent='Create a vote';
  els.modalBody.innerHTML='<form id="pollCreatorForm"><label class="modal-label" for="pollQuestion">What are you deciding?</label><input id="pollQuestion" class="modal-input" maxlength="120" placeholder="Choose the next map" required><div id="pollOptionFields" class="poll-option-fields"></div><button id="addPollOption" class="modal-secondary" type="button">＋ Add another choice</button><div id="pollCreatorError" class="error" role="status" aria-live="polite"></div><button class="primary-btn" type="submit">Start vote</button></form>';
  els.modal.hidden=false;
  const fields=document.getElementById('pollOptionFields');
  const addButton=document.getElementById('addPollOption');
  const form=document.getElementById('pollCreatorForm');
  const error=document.getElementById('pollCreatorError');
  const refreshChoices=()=>{
    const choices=[...fields.querySelectorAll('.poll-choice-field')];
    addButton.disabled=choices.length>=5;
    choices.forEach((choice,index)=>{
      choice.querySelector('.poll-choice-label').textContent='Choice '+(index+1);
      const remove=choice.querySelector('.poll-remove-choice');
      remove.hidden=choices.length<=2;
      remove.setAttribute('aria-label','Remove choice '+(index+1));
    });
  };
  const addChoice=()=>{
    const index=fields.querySelectorAll('.poll-choice-field').length;
    if (index>=5) return;
    const choice=document.createElement('div');
    choice.className='poll-choice-field';
    choice.innerHTML='<label class="modal-label poll-choice-label"></label><div class="poll-choice-input"><input class="modal-input poll-choice-value" maxlength="100" placeholder="Choice '+(index+1)+'" required><button class="poll-remove-choice" type="button" aria-label="Remove choice">×</button></div>';
    choice.querySelector('.poll-remove-choice').onclick=()=>{choice.remove();refreshChoices();};
    fields.appendChild(choice);
    refreshChoices();
  };
  addChoice();addChoice();
  addButton.onclick=addChoice;
  form.onsubmit=async event=>{
    event.preventDefault();
    const question=document.getElementById('pollQuestion').value.trim();
    const options=[...fields.querySelectorAll('.poll-choice-value')].map(input=>input.value.trim());
    if (!question||options.some(option=>!option)) {error.textContent='Enter a question and fill in every choice.';return;}
    const submit=form.querySelector('[type="submit"]');
    submit.disabled=true;
    const started=await startServerPoll(question,options);
    if (started) els.modal.hidden=true;
    else {submit.disabled=false;error.textContent='Could not start the vote. Try again.';}
  };
  document.getElementById('pollQuestion').focus();
}
function handleSharedServerEffects(server) {
  applyProfileTheme();
  const event=server?.nukeEvent;
  if (!event?.id||event.id===lastNukeEventId||Date.now()-Number(event.at||0)>12000) return;
  lastNukeEventId=event.id;
  if (!els.nukeOverlay) return;
  els.nukeOverlay.classList.remove('is-active');
  void els.nukeOverlay.offsetWidth;
  els.nukeOverlay.classList.add('is-active');
  document.documentElement.classList.remove('nuke-shaking');
  void document.documentElement.offsetWidth;
  document.documentElement.classList.add('nuke-shaking');
  playNukeSound();
  clearTimeout(nukeAnimationTimer);
  nukeAnimationTimer=window.setTimeout(()=>{
    els.nukeOverlay.classList.remove('is-active');
    document.documentElement.classList.remove('nuke-shaking');
  },9000);
}
function renderServerPoll() {
  const element=els.serverPoll;
  const poll=state.server?.activePoll;
  if (!element) return;
  const currentChannel=state.server&&channels().find(channel=>channel.id===state.channel);
  if (state.activeView!=='server'||state.dmFriend||currentChannel?.type==='announcement'||!poll||!Array.isArray(poll.options)||poll.options.length<2) {
    element.hidden=true;
    element.replaceChildren();
    return;
  }
  element.hidden=false;
  const votes=poll.votes&&typeof poll.votes==='object'?poll.votes:{};
  const total=Object.values(votes).filter(value=>Number.isInteger(Number(value))&&Number(value)>=0&&Number(value)<poll.options.length).length;
  const selected=Number(votes[state.user.key]);
  const heading=document.createElement('header');
  heading.className='server-poll-heading';
  const title=document.createElement('strong');
  title.textContent=poll.question||'Community vote';
  const summary=document.createElement('span');
  summary.textContent=(poll.createdByName?'Started by '+poll.createdByName+' · ':'')+total+' vote'+(total===1?'':'s')+' · Choose one';
  heading.append(title,summary);
  if (isServerOwner()||poll.createdByKey===state.user.key) {
    const close=document.createElement('button');
    close.type='button';close.className='server-poll-close';close.textContent='Close';
    close.onclick=()=>closeServerPoll(poll);
    heading.appendChild(close);
  }
  const options=document.createElement('div');
  options.className='server-poll-options';
  poll.options.forEach((label,index)=>{
    const count=Object.values(votes).filter(value=>Number(value)===index).length;
    const percent=total?Math.round(count/total*100):0;
    const option=document.createElement('button');
    option.type='button';option.className='server-poll-option'+(selected===index?' selected':'');
    option.setAttribute('aria-pressed',String(selected===index));
    const name=document.createElement('span');name.className='server-poll-option-name';name.textContent=label;
    const result=document.createElement('span');result.className='server-poll-result';result.textContent=count+' · '+percent+'%';
    const bar=document.createElement('span');bar.className='server-poll-bar';
    const fill=document.createElement('span');fill.className='server-poll-bar-fill';fill.style.width=percent+'%';bar.appendChild(fill);
    option.append(name,result,bar);
    option.onclick=()=>castServerPollVote(poll,index);
    options.appendChild(option);
  });
  element.replaceChildren(heading,options);
}
async function castServerPollVote(poll,index) {
  const server=state.server;
  if (!server||!Number.isInteger(index)||index<0||index>=poll.options.length) return;
  try {
    if (server.localOnly) {
      if (server.activePoll?.id!==poll.id) return;
      server.activePoll.votes=server.activePoll.votes||{};
      server.activePoll.votes[state.user.key]=index;
      saveLocalServers(localServers().map(item=>item.code===server.code?server:item));
      renderServerPoll();
    } else {
      const pollRef=db.ref('serverMeta/'+server.code+'/activePoll');
      if ((await pollRef.get()).val()?.id!==poll.id) return;
      await db.ref('serverMeta/'+server.code+'/activePoll/votes/'+state.user.key).set(index);
    }
  } catch (error) {showModerationNotice('Could not submit your vote.');}
}
async function closeServerPoll(poll) {
  const server=state.server;
  if (!server||(!isServerOwner()&&poll.createdByKey!==state.user.key)||server.activePoll?.id!==poll.id) return;
  try {
    if (server.localOnly) {
      delete server.activePoll;
      saveLocalServers(localServers().map(item=>item.code===server.code?server:item));
      renderServerPoll();
    } else await db.ref('serverMeta/'+server.code+'/activePoll').remove();
  } catch (error) {showModerationNotice('Could not close that vote.');}
}
function resizeImage(file) { return new Promise((resolve, reject) => { const reader = new FileReader(); reader.onerror = reject; reader.onload = () => { const image = new Image(); image.onload = () => { const scale = Math.min(1, 1000 / Math.max(image.width, image.height)); const canvas = document.createElement('canvas'); canvas.width = Math.round(image.width * scale); canvas.height = Math.round(image.height * scale); canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height); resolve(canvas.toDataURL('image/jpeg', .76)); }; image.onerror = reject; image.src = reader.result; }; reader.readAsDataURL(file); }); }
function resizeServerTagImage(file) {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith('image/')) return reject(new Error('Choose an image file.'));
    if (file.size > 5 * 1024 * 1024) return reject(new Error('Choose an image under 5 MB.'));
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read that image.'));
    reader.onload = () => {
      const image = new Image();
      image.onerror = () => reject(new Error('Could not decode that image.'));
      image.onload = () => {
        const size = 64;
        const scale = Math.max(size / image.width, size / image.height);
        const width = image.width * scale;
        const height = image.height * scale;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const context = canvas.getContext('2d');
        if (!context) return reject(new Error('Image editing is not supported in this browser.'));
        context.drawImage(image, (size - width) / 2, (size - height) / 2, width, height);
        resolve(canvas.toDataURL('image/webp', 0.72));
      };
      image.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}
const announcementTagImageInput = document.getElementById('announcementTagImage');
const announcementTagImagePreview = document.getElementById('announcementTagImagePreview');
const announcementTagImageStatus = document.getElementById('announcementTagImageStatus');
const announcementTagImageClear = document.getElementById('announcementTagImageClear');
announcementTagImageInput.addEventListener('change', async event => {
  const file = event.target.files[0];
  if (!file) return;
  announcementTagImageStatus.textContent = 'Preparing image…';
  try {
    announcementTagImageData = await resizeServerTagImage(file);
    announcementTagImagePreview.src = announcementTagImageData;
    announcementTagImagePreview.hidden = false;
    announcementTagImagePreview.dataset.shape = document.getElementById('announcementTagImageShape').value;
    announcementTagImageClear.hidden = false;
    announcementTagImageStatus.textContent = 'Cropped to a small tag image.';
    updateOwnerTagPreview();
  } catch (error) {
    announcementTagImageData = '';
    announcementTagImageStatus.textContent = error.message || 'Could not prepare that image.';
  } finally {
    announcementTagImageInput.value = '';
  }
});
document.getElementById('announcementTagImageShape').addEventListener('change', event => {
  announcementTagImagePreview.dataset.shape = event.target.value;
  updateOwnerTagPreview();
});
announcementTagImageClear.addEventListener('click', () => {
  announcementTagImageData = '';
  announcementTagImagePreview.hidden = true;
  announcementTagImagePreview.removeAttribute('src');
  announcementTagImageClear.hidden = true;
  announcementTagImageStatus.textContent = 'Image removed.';
  updateOwnerTagPreview();
});
function updateOwnerTagPreview() {
  const badge = document.getElementById('ownerTagBadgePreview');
  const username = document.getElementById('ownerTagUsernamePreview');
  const tag = normalizeServerTag({
    name:document.getElementById('announcementTag').value || 'Tag',
    emoji:document.getElementById('announcementTagEmoji').value,
    style:document.getElementById('announcementTagStyle').value,
    shape:document.getElementById('announcementTagShape').value,
    image:announcementTagImageData,
    imageShape:document.getElementById('announcementTagImageShape').value,
    textColor:document.getElementById('announcementTagTextColor').value,
    backgroundColor:document.getElementById('announcementTagBackground').value,
    borderColor:document.getElementById('announcementTagBorder').value,
    usernameStyle:document.getElementById('announcementTagUsernameStyle').value,
    usernameColorA:document.getElementById('announcementTagUsernameColorA').value,
    usernameColorB:document.getElementById('announcementTagUsernameColorB').value
  });
  badge.className = 'server-tag-badge server-tag-style-' + tag.style + ' server-tag-shape-' + tag.shape;
  badge.style.setProperty('--server-tag-text', tag.textColor);
  badge.style.setProperty('--server-tag-bg', tag.backgroundColor);
  badge.style.setProperty('--server-tag-border', tag.borderColor);
  badge.replaceChildren();
  if (tag.image) {
    const image = document.createElement('img');
    image.className = 'server-tag-icon server-tag-icon-' + tag.imageShape;
    image.src = tag.image;
    image.alt = '';
    badge.appendChild(image);
  }
  badge.append(document.createTextNode((tag.emoji ? tag.emoji + ' ' : '') + tag.name));
  username.dataset.serverNameStyle = tag.usernameStyle;
  username.style.setProperty('--server-username-a', tag.usernameColorA);
  username.style.setProperty('--server-username-b', tag.usernameColorB);
}
document.querySelectorAll('#ownerTagSettings input,#ownerTagSettings select,#announcementTag').forEach(control => {
  control.addEventListener('input', updateOwnerTagPreview);
  control.addEventListener('change', updateOwnerTagPreview);
});
updateOwnerTagPreview();
function renderMembers(data) {
  if (data !== state.serverMembers) state.serverPresence=data||{};
  const membersByKey=new Map();
  Object.entries(state.server?.members||{}).forEach(([key,member])=>{
    if (member&&typeof member==='object') membersByKey.set(member.key||key,{...member,key:member.key||key});
  });
  Object.values(state.serverPresence||{}).forEach(member=>{
    if (member&&typeof member==='object') membersByKey.set(member.key||member.name,{...membersByKey.get(member.key)||{},...member,key:member.key||member.name});
  });
  const typingContext=typingContextForCurrentView();
  const members=[...membersByKey.values()].map(member=>{
    const status=presenceStatusFor(member.key,typingContext);
    return {...member,status,online:status!=='offline'};
  }).sort((first,second)=>Number(second.online)-Number(first.online)||String(first.name||'').localeCompare(String(second.name||'')));
  state.serverMembers=Object.fromEntries(members.map(member=>[member.key||member.name,member]));
  els.memberCount.textContent=members.length;
  els.membersList.innerHTML='';
  members.forEach(member=>{
    const row=document.createElement('div');
    row.className='member '+(member.online?'online':'offline')+' presence-'+member.status;
    const rank=rankForMember(member.key,member.name);
    const rankText=rank?'<span class="rank-badge" style="--rank-color:'+esc(rank.color||'#9aa5b4')+'">'+esc(rank.name)+(rank.boostEmoji?(/^data:image\//i.test(rank.boostEmoji)?'<span class="server-rank-emoji server-rank-emoji-image"><img src="'+esc(rank.boostEmoji)+'" alt=""></span>':'<span class="server-rank-emoji">'+esc(rank.boostEmoji)+'</span>'):'')+'</span>':'Member';
    const statusText=presenceStatusLabel(member.status);
    row.setAttribute('aria-label',(member.name||'Member')+' · '+statusText);
    row.innerHTML=avatarMarkup(member,'member-avatar')+'<div class="member-copy"><div class="member-heading"><span class="member-name">'+esc(member.name||'Member')+'</span><span class="member-status is-'+member.status+'">'+statusText+'</span></div><div class="member-rank">'+rankText+'</div></div>';
    attachProfileTrigger(row,member.key,member);
    applyEquippedChatName(row.querySelector('.member-name'),member.key);
    els.membersList.appendChild(row);
  });
}
const RTC_CONFIG = { iceServers:[{urls:'stun:stun.l.google.com:19302'}] };
const CAMERA_VIDEO_CONSTRAINTS = {
  width:{ideal:1280},
  height:{ideal:720},
  frameRate:{ideal:30}
};
const VOICE_AUDIO_CONSTRAINTS = {
  echoCancellation:{ideal:true},
  noiseSuppression:{ideal:true},
  autoGainControl:{ideal:true},
  channelCount:{ideal:1}
};
function showVoicePermissionPrompt(channelId, videoMode) {
  const message = document.createElement('div');
  message.textContent = 'Allow access in the browser prompt. If permission was blocked, change it in your browser site settings and try again.';
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'voice-permission-button';
  button.textContent = videoMode ? 'Allow microphone and camera' : 'Allow microphone';
  button.onclick = () => joinVoice(channelId, videoMode);
  els.voiceMembers.replaceChildren(message, button);
}
async function joinVoice(channelId, videoMode = false) {
  if (!state.server || !channelId || !state.user || !state.user.key) return;
  try {
    await leaveVoice();
    state.mediaMode = videoMode ? 'camera' : 'audio';
    state.localStream = state.mediaMode === 'screen'
      ? await navigator.mediaDevices.getDisplayMedia({video:{width:{ideal:1920},height:{ideal:1080},frameRate:{ideal:30}},audio:true})
      : await navigator.mediaDevices.getUserMedia({audio:VOICE_AUDIO_CONSTRAINTS,video:videoMode ? CAMERA_VIDEO_CONSTRAINTS : false});
  }
  catch (error) {
    if (error && ['NotAllowedError', 'PermissionDeniedError'].includes(error.name)) {
      showVoicePermissionPrompt(channelId, videoMode);
    } else {
      els.voiceMembers.textContent = videoMode
        ? 'Could not access your microphone and camera. Check that the devices are connected and available.'
        : 'Could not access your microphone. Check that it is connected and available.';
    }
    return;
  }
  state.voiceChannel = channelId;
  els.voiceControls.hidden = false;
  els.muteVoice.textContent = 'Mute';
  els.popupStopShareBtn.hidden=true;
  els.popupScreenBtn.hidden=false;
  els.popupCameraBtn.textContent=videoMode?'Turn camera off':'Turn camera on';
  els.voiceMembers.textContent = '🎙 Microphone on · Connecting to voice...';
    els.voiceMembers.textContent = videoMode ? '▣ Video sharing on · Connecting...' : '🎙 Microphone on · Connecting to voice...';
    els.videoStage.hidden = !videoMode;
    if (els.mediaControlPopup) els.mediaControlPopup.hidden = !videoMode;
    if (videoMode) addLocalVideoTile();
  if (state.server.localOnly) {
    els.voiceMembers.textContent = '🎙 Microphone on · Online voice is unavailable for local servers.';
    els.messageInput.focus();
    return;
  }
  const voicePeerId = safe(state.user.key + '_' + voiceSessionId);
  state.voicePeerId = voicePeerId;
  state.voiceRef = db.ref('serverVoice/' + state.server.code + '/' + safe(channelId) + '/' + voicePeerId);
  try {
    await state.voiceRef.onDisconnect().remove();
    await state.voiceRef.set({key:state.user.key,peerId:voicePeerId,name:state.user.username,avatar:state.user.avatar||''});
  } catch (error) {
    els.voiceMembers.textContent = '🎙 Microphone on · Could not connect to online voice.';
    return;
  }
  const membersRef = db.ref('serverVoice/' + state.server.code + '/' + safe(channelId));
  const onMembers = snap => {
    const members = snap.val() || {};
    const participants=Object.entries(members).filter(([,member])=>member&&typeof member==='object');
    els.voiceMembers.replaceChildren();
    if (participants.length) {
      const heading=document.createElement('span');
      heading.className='voice-members-label';
      heading.textContent='IN CALL · '+participants.length;
      els.voiceMembers.appendChild(heading);
      participants.forEach(([key,member])=>{
        const chip=document.createElement('span');
        chip.className='voice-member-chip';
        const avatar=document.createElement('span');
        avatar.className='voice-member-avatar';
        const nameParts=String(member.name||'?').trim().split(/[\s_-]+/).filter(Boolean);
        const initials=(nameParts.length>1?nameParts[0][0]+nameParts[1][0]:(nameParts[0]||'?').slice(0,2)).toUpperCase();
        const memberKey=member.key||member.accountKey;
        const avatarSource=String(member.avatar||state.serverMembers[memberKey]?.avatar||'');
        if (/^https:\/\//i.test(avatarSource)||/^data:image\/[a-z0-9.+-]+;base64,/i.test(avatarSource)) {
          const image=document.createElement('img');
          image.alt='';
          image.src=avatarSource;
          image.onerror=()=>{avatar.classList.remove('has-image');avatar.replaceChildren();avatar.textContent=initials;};
          avatar.classList.add('has-image');
          avatar.appendChild(image);
        } else avatar.textContent=initials;
        const name=document.createElement('span');
        name.textContent=member.name||'Member';
        chip.append(avatar,name);
        if (String(key)===String(state.voicePeerId)) chip.dataset.self='true';
        els.voiceMembers.appendChild(chip);
      });
    } else {
      els.voiceMembers.textContent='Waiting for others to join';
    }
    Object.keys(members).filter(key => key !== state.voicePeerId).forEach(key => {
      if (state.voicePeerId < key) connectVoicePeer(key, true);
    });
  };
  membersRef.on('value', onMembers);
  state.voiceMembersUnsub = () => membersRef.off('value', onMembers);
  const signalsRef = db.ref('voiceSignals/' + state.server.code + '/' + safe(channelId) + '/' + voicePeerId);
  const onSignal = snap => handleVoiceSignal(snap.key, snap.val());
  signalsRef.on('child_added', onSignal);
  state.voiceSignalUnsub = () => signalsRef.off('child_added', onSignal);
  els.messageInput.focus();
}
function connectVoicePeer(remoteKey, initiator) {
  if (!remoteKey || !state.localStream) return null;
  if (state.peers[remoteKey]) return state.peers[remoteKey];
  const peer = new RTCPeerConnection(RTC_CONFIG);
  state.peers[remoteKey] = peer;
  state.localStream.getTracks().forEach(track => peer.addTrack(track, state.localStream));
  peer.ontrack = event => { const stream = event.streams[0]; if (event.track.kind === 'video') addVideoTile(remoteKey, stream, 'Remote video'); else { const audio = document.createElement('audio'); audio.autoplay = true; audio.srcObject = stream; audio.dataset.peer = remoteKey; els.remoteAudio.appendChild(audio); } };
  peer.onicecandidate = event => { if (event.candidate) sendVoiceSignal(remoteKey, {type:'candidate',candidate:event.candidate.toJSON()}); };
  peer.onconnectionstatechange = () => { if (['failed','closed','disconnected'].includes(peer.connectionState)) closeVoicePeer(remoteKey); };
  if (initiator) peer.createOffer().then(offer => peer.setLocalDescription(offer).then(() => sendVoiceSignal(remoteKey, {type:'offer',sdp:offer.sdp}))).catch(() => {});
  return peer;
}
function sendVoiceSignal(remoteKey, payload) { if (!state.server || !state.voiceChannel || !state.voicePeerId) return; db.ref('voiceSignals/' + state.server.code + '/' + safe(state.voiceChannel) + '/' + remoteKey).push({from:state.voicePeerId,accountKey:state.user.key,...payload}); }
async function handleVoiceSignal(signalKey, signal) {
  if (!signal || !signal.from || signal.from === state.user.key || !state.localStream) return;
  const peer = connectVoicePeer(signal.from, false);
  if (!peer) return;
  if (signal.type === 'offer') { await peer.setRemoteDescription({type:'offer',sdp:signal.sdp}); const answer = await peer.createAnswer(); await peer.setLocalDescription(answer); sendVoiceSignal(signal.from, {type:'answer',sdp:answer.sdp}); }
  else if (signal.type === 'answer') await peer.setRemoteDescription({type:'answer',sdp:signal.sdp});
  else if (signal.type === 'candidate') { try { await peer.addIceCandidate(signal.candidate); } catch (error) {} }
  else if (signal.type === 'stop-screen-share') document.querySelector('[data-video-peer="' + signal.from + '"]')?.remove();
  db.ref('voiceSignals/' + state.server.code + '/' + safe(state.voiceChannel) + '/' + state.voicePeerId + '/' + signalKey).remove();
}
function closeVoicePeer(remoteKey) { const peer = state.peers[remoteKey]; if (peer) peer.close(); delete state.peers[remoteKey]; document.querySelectorAll('audio[data-peer="' + remoteKey + '"], [data-video-peer="' + remoteKey + '"]').forEach(element => element.remove()); }
function addVideoTile(key, stream, label) {
  if (!els.videoStage) return;
  let tile = document.querySelector('[data-video-peer="' + key + '"]');
  if (!tile) {
    tile = document.createElement('div');
    tile.className = 'video-tile';
    tile.dataset.videoPeer = key;
    const video = document.createElement('video');
    video.autoplay = true;
    video.playsInline = true;
    const labelElement = document.createElement('span');
    labelElement.textContent = label;
    const fullscreenButton = document.createElement('button');
    fullscreenButton.type = 'button';
    fullscreenButton.className = 'video-fullscreen-btn';
    fullscreenButton.textContent = 'Fullscreen';
    fullscreenButton.setAttribute('aria-label', 'Fullscreen ' + label);
    fullscreenButton.title = 'Fullscreen';
    fullscreenButton.onclick = async event => {
      event.stopPropagation();
      try {
        if (document.fullscreenElement === tile) await document.exitFullscreen();
        else await tile.requestFullscreen();
      } catch (error) {
        showError('Could not fullscreen this video.');
      }
    };
    tile.append(video,labelElement,fullscreenButton);
    els.videoStage.appendChild(tile);
  }
  tile.querySelector('video').srcObject = stream;
  if (key==='local') {
    const videoEnabled=stream.getVideoTracks().some(track=>track.enabled&&track.readyState==='live');
    tile.classList.toggle('video-disabled',!videoEnabled);
  }
}
function addLocalVideoTile() {
  const localTile=document.querySelector('[data-video-peer="local"]');
  const shareNotice=els.videoStage.querySelector('[data-local-screen-share]');
  if (state.mediaMode==='screen') {
    localTile?.remove();
    if (!shareNotice) {
      const notice=document.createElement('div');
      notice.className='video-share-notice';
      notice.dataset.localScreenShare='';
      notice.textContent='Your screen is being shared';
      els.videoStage.appendChild(notice);
    }
    return;
  }
  shareNotice?.remove();
  addVideoTile('local',state.localStream,'Your camera');
}
async function stopScreenShare() {
  if (!state.localStream||state.mediaMode!=='screen') return;
  const screenTrack=state.localStream.getVideoTracks()[0];
  state.mediaMode='audio';
  if (screenTrack) {
    state.localStream.removeTrack(screenTrack);
    Object.values(state.peers).forEach(peer=>{
      const sender=peer.getSenders().find(item=>item.track&&item.track.kind==='video');
      if (sender) sender.replaceTrack(null).catch(()=>{});
    });
    screenTrack.stop();
  }
  document.querySelector('[data-video-peer="local"]')?.remove();
  els.videoStage.querySelector('[data-local-screen-share]')?.remove();
  els.popupScreenBtn.hidden=false;
  els.popupStopShareBtn.hidden=true;
  els.popupCameraBtn.textContent='Turn camera on';
  Object.keys(state.peers).forEach(key=>sendVoiceSignal(key,{type:'stop-screen-share'}));
}
async function switchVideoSource(mode) {
  if (!state.localStream || !state.voiceChannel) return;
  try {
    const newVideoStream = mode === 'screen'
      ? await navigator.mediaDevices.getDisplayMedia({video:{width:{ideal:1920},height:{ideal:1080},frameRate:{ideal:30}},audio:false})
      : await navigator.mediaDevices.getUserMedia({audio:false,video:CAMERA_VIDEO_CONSTRAINTS});
    const newVideoTrack = newVideoStream.getVideoTracks()[0];
    const oldVideoTracks = state.localStream.getVideoTracks();
    state.localStream.removeTrack(oldVideoTracks[0]);
    oldVideoTracks.forEach(track => track.stop());
    state.localStream.addTrack(newVideoTrack);
    Object.values(state.peers).forEach(peer => {
      const sender = peer.getSenders().find(item => item.track && item.track.kind === 'video');
      if (sender) sender.replaceTrack(newVideoTrack);
    });
    state.mediaMode = mode;
    addLocalVideoTile();
    els.popupCameraBtn.textContent = mode === 'screen' ? 'Turn camera on' : 'Turn camera off';
    els.popupScreenBtn.hidden=mode==='screen';
    els.popupStopShareBtn.hidden=mode!=='screen';
    newVideoTrack.onended = () => { if (state.mediaMode === 'screen') stopScreenShare(); };
  } catch (error) {
    showError(mode === 'screen' ? 'Screen sharing was cancelled.' : 'Camera permission is required.');
  }
}
async function toggleCamera() {
  if (!state.localStream || !state.voiceChannel) return;
  if (state.mediaMode === 'screen') {
    await switchVideoSource('camera');
    return;
  }
  const track = state.localStream.getVideoTracks()[0];
  if (!track) {
    await switchVideoSource('camera');
    return;
  }
  track.enabled = !track.enabled;
  els.popupCameraBtn.textContent = track.enabled ? 'Turn camera off' : 'Turn camera on';
  const localTile = document.querySelector('[data-video-peer="local"]');
  if (localTile) localTile.classList.toggle('video-disabled', !track.enabled);
}
async function leaveVoice() {
  if (state.voiceMembersUnsub) state.voiceMembersUnsub();
  if (state.voiceSignalUnsub) state.voiceSignalUnsub();
  Object.keys(state.peers).forEach(closeVoicePeer);
  if (state.voiceRef) {
    const voiceRef=state.voiceRef;
    try {
      await voiceRef.remove();
      await voiceRef.onDisconnect().cancel();
    } catch(error) {
      console.warn('[Sektor] Voice presence cleanup will finish on disconnect.',error);
    }
  }
  if (state.localStream) state.localStream.getTracks().forEach(track => track.stop());
  state.voiceMembersUnsub=state.voiceSignalUnsub=state.voiceRef=state.localStream=null;
  state.voiceChannel=null;
  state.voicePeerId=null;
  state.mediaMode='audio';
  state.peers={};
  if (els.voiceControls) els.voiceControls.hidden=true;
  if (els.voiceMembers) els.voiceMembers.textContent='';
  if (els.videoStage) {els.videoStage.innerHTML='';els.videoStage.hidden=true;}
  if (els.mediaControlPopup) els.mediaControlPopup.hidden=true;
  if (els.popupStopShareBtn) els.popupStopShareBtn.hidden=true;
  if (els.popupScreenBtn) els.popupScreenBtn.hidden=false;
}
async function publishAnnouncement() {
  if (!state.server || !hasServerPermission('manageAnnouncements')) return;
  const text = els.announcementInput.value.trim();
  const composeError = document.getElementById('announcementComposeError');
  composeError.textContent = '';
  if (!text) {
    composeError.textContent = 'Write an announcement first.';
    els.announcementInput.focus();
    return;
  }
  const tagName = String(document.getElementById('announcementTag').value || '').trim().replace(/\s+/g, ' ').slice(0, 24);
  const announcement = {text:text.slice(0,240),by:state.user.username,ts:Date.now()};
  if (isServerOwner() && tagName) {
    announcement.tag = normalizeServerTag({
      name:tagName,
      emoji:document.getElementById('announcementTagEmoji').value,
      style:document.getElementById('announcementTagStyle').value,
      shape:document.getElementById('announcementTagShape').value,
      textColor:document.getElementById('announcementTagTextColor').value,
      backgroundColor:document.getElementById('announcementTagBackground').value,
      borderColor:document.getElementById('announcementTagBorder').value,
      image:announcementTagImageData,
      imageShape:document.getElementById('announcementTagImageShape').value,
      usernameStyle:document.getElementById('announcementTagUsernameStyle').value,
      usernameColorA:document.getElementById('announcementTagUsernameColorA').value,
      usernameColorB:document.getElementById('announcementTagUsernameColorB').value
    });
  }
  try {
    if (state.server.localOnly) {
      const existing = Array.isArray(state.server.announcements) ? state.server.announcements : [];
      state.server.announcements = [...existing, announcement];
      saveLocalServers(localServers().map(server => server.code === state.server.code ? state.server : server));
    } else {
      await db.ref('serverMeta/' + state.server.code + '/announcements').push({...announcement,ts:firebase.database.ServerValue.TIMESTAMP});
    }
    els.announcementInput.value = '';
    document.getElementById('announcementTag').value = '';
    document.getElementById('announcementTagEmoji').value = '';
    announcementTagImageData = '';
    document.getElementById('announcementTagImage').value = '';
    document.getElementById('announcementTagImagePreview').hidden = true;
    document.getElementById('announcementTagImagePreview').removeAttribute('src');
    document.getElementById('announcementTagImageClear').hidden = true;
    document.getElementById('announcementComposeModal').hidden = true;
    renderServer();
    if (state.channel && channels().find(channel => channel.id === state.channel)?.type === 'announcement') {
      els.announcement.scrollTop = 0;
    }
  } catch (error) {
    composeError.textContent = 'Could not publish the announcement. Try again.';
  }
}
function openAnnouncementComposer() {
  if (!state.server || !hasServerPermission('manageAnnouncements')) return;
  document.getElementById('announcementComposeError').textContent = '';
  document.getElementById('ownerTagControls').hidden = !isServerOwner();
  document.getElementById('announcementComposeModal').hidden = false;
  els.announcementInput.focus();
}
function closeAnnouncementComposer() {
  document.getElementById('announcementComposeModal').hidden = true;
}
async function deleteAnnouncement(announcement, button) {
  const server = state.server;
  if (!server || !hasServerPermission('manageAnnouncements') || !announcement.announcementKey || !button) return;
  if (button.dataset.confirming !== 'true') {
    button.dataset.confirming = 'true';
    button.textContent = 'Confirm?';
    button.setAttribute('aria-label', 'Confirm deleting announcement');
    button.title = 'Click again to delete this announcement';
    window.setTimeout(() => {
      if (!button.isConnected || button.dataset.confirming !== 'true') return;
      button.dataset.confirming = 'false';
      button.textContent = 'Delete';
      button.setAttribute('aria-label', 'Delete announcement');
      button.title = '';
    }, 5000);
    return;
  }
  button.disabled = true;
  button.textContent = 'Deleting…';
  try {
    if (!server.localOnly) {
      const path = announcement.announcementSource === 'legacy'
        ? 'announcement'
        : 'announcements/' + safe(announcement.announcementKey);
      await db.ref('serverMeta/' + server.code + '/' + path).remove();
    }
    if (announcement.announcementSource === 'legacy') {
      delete server.announcement;
    } else if (Array.isArray(server.announcements)) {
      server.announcements = server.announcements.filter((item, index) =>
        announcement.announcementKey.startsWith('index:')
          ? index !== announcement.announcementIndex
          : String(item && item.id) !== announcement.announcementKey
      );
    } else if (server.announcements && typeof server.announcements === 'object') {
      delete server.announcements[announcement.announcementKey];
    }
    if (server.localOnly) saveLocalServers(localServers().map(saved => saved.code === server.code ? server : saved));
    if (state.server && state.server.code === server.code) renderServer();
  } catch (error) {
    console.error('[Sektor] Could not delete this announcement.', error);
    button.disabled = false;
    button.textContent = 'Retry';
    button.title = 'Could not delete the announcement. Click to try again.';
    let status = els.announcementText.querySelector('.announcement-error');
    if (!status) {
      status = document.createElement('div');
      status.className = 'announcement-error';
      els.announcementText.appendChild(status);
    }
    status.textContent = 'Could not delete the announcement. Check your connection and try again.';
  }
}
function openAddChannelModal() { if (!state.server || (state.server.ownerKey !== state.user.key&&!isGlobalOwner())) return; els.modalTitle.textContent = 'Add channel'; els.modalBody.innerHTML = '<label class="modal-label" for="newChannelName">Channel name</label><input id="newChannelName" class="modal-input" maxlength="24" value="new-channel" placeholder="chat-room"><label class="modal-label" for="newChannelType">Channel type</label><select id="newChannelType" class="modal-input"><option value="text">Chat · messages and images</option><option value="voice">Voice · live audio</option><option value="games">Games · party games</option><option value="announcement">Announcements · owner only</option></select><label class="modal-label" for="newChannelTopic">Topic</label><input id="newChannelTopic" class="modal-input" maxlength="80" placeholder="What is this channel for?"><div id="modalError" class="error"></div><button id="saveChannel" class="primary-btn">Create channel</button>'; els.modal.hidden = false; const nameInput = document.getElementById('newChannelName'); nameInput.focus(); nameInput.select(); document.getElementById('saveChannel').onclick = async () => { const name = nameInput.value.trim(); const type = document.getElementById('newChannelType').value; const topic = document.getElementById('newChannelTopic').value.trim(); const error = document.getElementById('modalError'); if (!name) { error.textContent = 'Enter a channel name.'; return; } const id = safe(name.toLowerCase().replace(/\s+/g,'-')); const channel = {name:name.slice(0,24),type:type === 'games' ? 'text' : type,topic:(type === 'games' ? '[games] ' : '') + (topic.slice(0,80) || (type === 'voice' ? 'Join the conversation.' : type === 'games' ? 'Party games for the server.' : type === 'announcement' ? 'Owner updates only.' : 'A new place to talk.'))}; try { if (state.server.localOnly) { state.server.channels[id] = channel; saveLocalServers(localServers().map(server => server.code === state.server.code ? state.server : server)); renderServer(); } else { await db.ref('serverMeta/' + state.server.code + '/channels/' + id).set(channel); } els.modal.hidden = true; } catch (saveError) { error.textContent = 'Could not create this channel.'; } }; }
function openRankModal() { if (!state.server || (state.server.ownerKey !== state.user.key&&!isGlobalOwner())) return; const members = Object.values(state.serverMembers || {}).filter(member => member.key !== state.user.key); const presetRanks = [
    {name:'Moderator', color:'#5bc0eb', permissions:{manage:true, announce:true}},
    {name:'VIP', color:'#f4c542', permissions:{manage:false, announce:true}},
    {name:'Support', color:'#7ae582', permissions:{manage:false, announce:false}},
    {name:'Staff', color:'#ff9f1c', permissions:{manage:true, announce:true}},
    {name:'Guest', color:'#a8b2c0', permissions:{manage:false, announce:false}}
  ];
  els.modalTitle.textContent = 'Manage custom ranks';
  els.modalBody.innerHTML = '<label class="modal-label" for="rankMember">Member</label><select id="rankMember" class="modal-input">' + (members.length ? members.map(member => '<option value="' + esc(member.key) + '">' + esc(member.name) + '</option>').join('') : '<option value="">No other members online</option>') + '</select>' +
    '<div class="rank-presets" style="display:flex;flex-wrap:wrap;gap:6px;margin:12px 0 8px;">' + presetRanks.map(preset => '<button type="button" class="modal-secondary" data-rank-preset="' + esc(preset.name) + '" style="width:auto; margin:0; padding:7px 10px; border-radius:999px;">' + esc(preset.name) + '</button>').join('') + '</div>' +
    '<label class="modal-label" for="rankName">Rank name</label><input id="rankName" class="modal-input" maxlength="20" placeholder="Moderator, VIP, Member"><label class="modal-label" for="rankColor">Rank color</label><input id="rankColor" class="modal-color" type="color" value="#9aa5b4"><label class="rank-check"><input id="rankManage" type="checkbox"> Can manage channels and members</label><label class="rank-check"><input id="rankAnnounce" type="checkbox"> Can publish announcements</label><button id="clearRank" class="modal-secondary"' + (members.length ? '' : ' disabled') + '>Remove rank</button><div id="modalError" class="error"></div><button id="saveRank" class="primary-btn"' + (members.length ? '' : ' disabled') + '>Save custom rank</button>';
  els.modal.hidden = false; const memberSelect = document.getElementById('rankMember'); const rankNameInput = document.getElementById('rankName'); const rankColorInput = document.getElementById('rankColor'); const rankManageInput = document.getElementById('rankManage'); const rankAnnounceInput = document.getElementById('rankAnnounce'); const fillRank = () => { const existing = state.server.ranks && state.server.ranks[memberSelect.value]; const rank = typeof existing === 'object' ? existing : null; rankNameInput.value = rank ? rank.name : (typeof existing === 'string' ? existing : ''); rankColorInput.value = rank && rank.color || '#9aa5b4'; rankManageInput.checked = !!(rank && rank.permissions && rank.permissions.manage); rankAnnounceInput.checked = !!(rank && rank.permissions && rank.permissions.announce); }; const applyPreset = (preset) => { rankNameInput.value = preset.name; rankColorInput.value = preset.color; rankManageInput.checked = !!preset.permissions.manage; rankAnnounceInput.checked = !!preset.permissions.announce; }; Array.from(document.querySelectorAll('[data-rank-preset]')).forEach(button => { const presetName = button.getAttribute('data-rank-preset'); const preset = presetRanks.find(item => item.name === presetName); if (preset) button.onclick = () => applyPreset(preset); }); memberSelect.onchange = fillRank; fillRank(); document.getElementById('saveRank').onclick = async () => { const memberKey = memberSelect.value; const rankName = rankNameInput.value.trim(); const rank = {name:rankName.slice(0,20),color:rankColorInput.value,permissions:{manage:rankManageInput.checked,announce:rankAnnounceInput.checked}}; if (!memberKey || !rankName) { document.getElementById('modalError').textContent = 'Choose a member and enter a rank name.'; return; } try { state.server.ranks = state.server.ranks || {}; state.server.ranks[memberKey] = rank; if (state.server.localOnly) { saveLocalServers(localServers().map(server => server.code === state.server.code ? state.server : server)); } else { await db.ref('serverMeta/' + state.server.code + '/ranks/' + memberKey).set(rank); } renderMembers(state.serverMembers); els.modal.hidden = true; } catch (error) { document.getElementById('modalError').textContent = 'Could not save this rank.'; } }; document.getElementById('clearRank').onclick = async () => { const memberKey = memberSelect.value; if (!memberKey) { document.getElementById('modalError').textContent = 'Choose a member to remove.'; return; } try { if (!state.server.ranks) state.server.ranks = {}; delete state.server.ranks[memberKey]; if (state.server.localOnly) { saveLocalServers(localServers().map(server => server.code === state.server.code ? state.server : server)); } else { await db.ref('serverMeta/' + state.server.code + '/ranks/' + memberKey).remove(); } renderMembers(state.serverMembers); els.modal.hidden = true; } catch (error) { document.getElementById('modalError').textContent = 'Could not remove this rank.'; } }; }
async function leaveCurrentServer(server) {
  if (!server) return;
  try {
    if (!server.localOnly && server.ownerKey!==state.user.key&&server.ownerAccountKey!==state.user.key) {
      try{
        await db.ref('serverMeta/'+server.code+'/members/'+state.user.key).remove();
      }catch(error){
        console.warn('[Sektor] Remote member cleanup was denied; leaving locally.',error);
      }
    }
    if (!server.localOnly && state.presenceRef && state.server?.code === server.code) {
      try {
        await state.presenceRef.onDisconnect().cancel();
        await state.presenceRef.remove();
      }catch(error){
        console.warn('[Sektor] Remote presence cleanup was denied; leaving locally.',error);
      }
    }
    await clearSubscriptions();
    const joined = JSON.parse(localStorage.getItem('vusServersJoined') || '[]')
      .filter(code => String(code).toUpperCase() !== String(server.code).toUpperCase());
    localStorage.setItem('vusServersJoined', JSON.stringify(joined));
    markServerLeft(server.code);
    state.servers = state.servers.filter(item => item.code !== server.code);
    state.server = null;
    applyProfileTheme();
    renderServerPoll();
    state.channel = '';
    state.lastServerCode = '';
    els.modal.hidden = true;
    renderServerRail();
    if (state.servers.length) {
      await selectServer(state.servers[0].code);
      return;
    }
    els.serverName.textContent = 'Select a server';
    els.serverCode.textContent = '';
    els.copyServerInvite.hidden=true;els.copyInviteStatus.textContent='';
    els.serverSettings.hidden = true;
    els.editModeBtn.hidden = true;
    els.textChannels.replaceChildren();
    els.voiceChannels.replaceChildren();
    els.messages.innerHTML = '<div class="empty-state">Select a server to start talking.</div>';
    els.messageForm.hidden = true;
    els.memberCount.textContent = '0';
    els.membersList.replaceChildren();
  } catch (error) {
    showError('Could not leave that server.');
  }
}

function openServerSettings() {
  if (!state.server) return;
  const server = state.server;
  if (!hasServerPermission('manageServer')) {
    openLeaveServerConfirm(server);
    return;
  }
  els.modalTitle.textContent = 'Customize server';
  const modalCard=els.modal.querySelector('.modal-card');
  modalCard?.classList.remove('sektor-shop-modal','sektor-profile-modal','sektor-server-setup-modal','sektor-server-join-modal');
  modalCard?.classList.add('sektor-server-settings-modal');
  els.modalBody.innerHTML = '<div class="server-settings-tabs" role="tablist"><button type="button" class="active" data-server-tab="overview">Overview</button><button type="button" data-server-tab="appearance">Appearance</button><button type="button" data-server-tab="community">Community</button><button type="button" data-server-tab="safety">Safety</button></div><div class="server-settings-preview"><div id="serverSettingsPreviewBanner" class="server-settings-preview-banner"></div><div class="server-settings-preview-body"><span id="serverSettingsPreviewIcon"></span><div><strong id="serverSettingsPreviewName"></strong><small id="serverSettingsPreviewDescription"></small></div></div></div><div class="server-settings-pages"><section data-server-page="overview"><label class="modal-label" for="settingsServerName">Server name</label><input id="settingsServerName" class="modal-input" maxlength="32"><label class="modal-label" for="settingsDescription">Description</label><textarea id="settingsDescription" class="modal-input server-settings-description" maxlength="160" rows="3" placeholder="What is this server about?"></textarea><label class="modal-label" for="settingsWelcome">Welcome message</label><textarea id="settingsWelcome" class="modal-input server-settings-description" maxlength="240" rows="3" placeholder="Shown to members when they join"></textarea></section><section data-server-page="appearance" hidden><label class="modal-label" for="settingsAccent">Accent color</label><input id="settingsAccent" class="modal-color" type="color"><label class="modal-label" for="settingsIcon">Server icon</label><input id="settingsIcon" class="profile-file" type="file" accept="image/*"><label class="modal-label" for="settingsBanner">Server banner</label><input id="settingsBanner" class="profile-file" type="file" accept="image/*"><label class="modal-label" for="settingsBannerPosition">Banner position</label><select id="settingsBannerPosition" class="modal-input"><option value="left">Left</option><option value="center">Center</option><option value="right">Right</option></select></section><section data-server-page="community" hidden><label class="server-settings-toggle"><span><strong>Public discovery</strong><small>Allow this server to appear in discovery</small></span><input id="settingsVisibility" type="checkbox"></label><label class="server-settings-toggle"><span><strong>Join approval</strong><small>Review members before they can enter</small></span><input id="settingsJoinApproval" type="checkbox"></label><label class="server-settings-toggle"><span><strong>All-message notifications</strong><small>Notify members for regular server messages</small></span><input id="settingsNotifications" type="checkbox"></label><label class="modal-label" for="settingsSlowmode">Channel slowmode</label><select id="settingsSlowmode" class="modal-input"><option value="0">Off</option><option value="5">5 seconds</option><option value="15">15 seconds</option><option value="30">30 seconds</option><option value="60">1 minute</option></select></section><section data-server-page="safety" hidden><label class="server-settings-toggle"><span><strong>Age-restricted community</strong><small>Mark the server as mature or 18+</small></span><input id="settingsNsfw" type="checkbox"></label><label class="server-settings-toggle"><span><strong>Invite-only joins</strong><small>Require an invite code for every join</small></span><input id="settingsInviteOnly" type="checkbox"></label><div class="server-settings-stat-grid"><div><strong id="serverSettingsMemberCount">0</strong><small>Members</small></div><div><strong id="serverSettingsChannelCount">0</strong><small>Channels</small></div><div><strong id="serverSettingsRoleCount">0</strong><small>Ranks</small></div></div></section></div><div id="modalError" class="error"></div><div class="server-settings-actions"><button id="saveServerSettings" class="primary-btn">Save changes</button><button id="deleteServer" class="modal-danger" type="button">Delete server</button></div>';
  els.modalBody.innerHTML = '<div class="server-settings-tabs" role="tablist"><button type="button" class="active" data-server-tab="overview">Overview</button><button type="button" data-server-tab="appearance">Appearance</button><button type="button" data-server-tab="community">Community</button><button type="button" data-server-tab="safety">Safety</button></div><div class="server-settings-preview"><div id="serverSettingsPreviewBanner" class="server-settings-preview-banner"></div><div class="server-settings-preview-body"><span id="serverSettingsPreviewIcon"></span><div><strong id="serverSettingsPreviewName"></strong><small id="serverSettingsPreviewDescription"></small></div></div></div><div class="server-settings-pages"><section data-server-page="overview"><label class="modal-label" for="settingsServerName">Server name</label><input id="settingsServerName" class="modal-input" maxlength="32"><label class="modal-label" for="settingsDescription">Description</label><textarea id="settingsDescription" class="modal-input server-settings-description" maxlength="160" rows="3" placeholder="What is this server about?"></textarea><label class="modal-label" for="settingsWelcome">Welcome message</label><textarea id="settingsWelcome" class="modal-input server-settings-description" maxlength="240" rows="3" placeholder="Shown to members when they join"></textarea></section><section data-server-page="appearance" hidden><label class="modal-label" for="settingsAccent">Accent color</label><input id="settingsAccent" class="modal-color" type="color"><label class="modal-label" for="settingsIcon">Server icon</label><input id="settingsIcon" class="profile-file" type="file" accept="image/*"><label class="modal-label" for="settingsBanner">Server banner</label><input id="settingsBanner" class="profile-file" type="file" accept="image/*"><label class="modal-label" for="settingsBannerPosition">Banner position</label><select id="settingsBannerPosition" class="modal-input"><option value="left">Left</option><option value="center">Center</option><option value="right">Right</option></select></section><section data-server-page="community" hidden><label class="server-settings-toggle"><span><strong>Public discovery</strong><small>Allow this server to appear in discovery</small></span><input id="settingsVisibility" type="checkbox"></label><label class="server-settings-toggle"><span><strong>Join approval</strong><small>Review members before they can enter</small></span><input id="settingsJoinApproval" type="checkbox"></label><label class="server-settings-toggle"><span><strong>All-message notifications</strong><small>Notify members for regular server messages</small></span><input id="settingsNotifications" type="checkbox"></label><label class="modal-label" for="settingsSlowmode">Channel slowmode</label><select id="settingsSlowmode" class="modal-input"><option value="0">Off</option><option value="5">5 seconds</option><option value="15">15 seconds</option><option value="30">30 seconds</option><option value="60">1 minute</option></select></section><section data-server-page="safety" hidden><label class="server-settings-toggle"><span><strong>Age-restricted community</strong><small>Mark the server as mature or 18+</small></span><input id="settingsNsfw" type="checkbox"></label><label class="server-settings-toggle"><span><strong>Invite-only joins</strong><small>Require an invite code for every join</small></span><input id="settingsInviteOnly" type="checkbox"></label><div class="server-settings-stat-grid"><div><strong id="serverSettingsMemberCount">0</strong><small>Members</small></div><div><strong id="serverSettingsChannelCount">0</strong><small>Channels</small></div><div><strong id="serverSettingsRoleCount">0</strong><small>Ranks</small></div></div></section></div><div id="modalError" class="error"></div><div class="server-settings-actions"><button id="saveServerSettings" class="primary-btn">Save changes</button><button id="deleteServer" class="modal-danger" type="button">Delete server</button></div>';
  els.modalBody.innerHTML = '<div class="server-settings-tabs" role="tablist"><button type="button" class="active" data-server-tab="overview">Overview</button><button type="button" data-server-tab="appearance">Appearance</button><button type="button" data-server-tab="community">Community</button><button type="button" data-server-tab="safety">Safety</button></div><div class="server-settings-preview"><div id="serverSettingsPreviewBanner" class="server-settings-preview-banner"></div><div class="server-settings-preview-body"><span id="serverSettingsPreviewIcon"></span><div><strong id="serverSettingsPreviewName"></strong><small id="serverSettingsPreviewDescription"></small></div></div></div><div class="server-settings-pages"><section data-server-page="overview"><label class="modal-label" for="settingsServerName">Server name</label><input id="settingsServerName" class="modal-input" maxlength="32"><label class="modal-label" for="settingsDescription">Description</label><textarea id="settingsDescription" class="modal-input server-settings-description" maxlength="160" rows="3" placeholder="What is this server about?"></textarea><label class="modal-label" for="settingsWelcome">Welcome message</label><textarea id="settingsWelcome" class="modal-input server-settings-description" maxlength="240" rows="3" placeholder="Shown to members when they join"></textarea></section><section data-server-page="appearance" hidden><label class="modal-label" for="settingsAccent">Accent color</label><input id="settingsAccent" class="modal-color" type="color"><label class="modal-label" for="settingsIcon">Server icon</label><input id="settingsIcon" class="profile-file" type="file" accept="image/*"><label class="modal-label" for="settingsBanner">Server banner</label><input id="settingsBanner" class="profile-file" type="file" accept="image/*"><label class="modal-label" for="settingsBannerPosition">Banner position</label><select id="settingsBannerPosition" class="modal-input"><option value="left">Left</option><option value="center">Center</option><option value="right">Right</option></select></section><section data-server-page="community" hidden><label class="server-settings-toggle"><span><strong>Public discovery</strong><small>Allow this server to appear in discovery</small></span><input id="settingsVisibility" type="checkbox"></label><label class="server-settings-toggle"><span><strong>Join approval</strong><small>Review members before they can enter</small></span><input id="settingsJoinApproval" type="checkbox"></label><label class="server-settings-toggle"><span><strong>All-message notifications</strong><small>Notify members for regular server messages</small></span><input id="settingsNotifications" type="checkbox"></label><label class="modal-label" for="settingsSlowmode">Channel slowmode</label><select id="settingsSlowmode" class="modal-input"><option value="0">Off</option><option value="5">5 seconds</option><option value="15">15 seconds</option><option value="30">30 seconds</option><option value="60">1 minute</option></select></section><section data-server-page="safety" hidden><label class="server-settings-toggle"><span><strong>Age-restricted community</strong><small>Mark the server as mature or 18+</small></span><input id="settingsNsfw" type="checkbox"></label><label class="server-settings-toggle"><span><strong>Invite-only joins</strong><small>Require an invite code for every join</small></span><input id="settingsInviteOnly" type="checkbox"></label><div class="server-settings-stat-grid"><div><strong id="serverSettingsMemberCount">0</strong><small>Members</small></div><div><strong id="serverSettingsChannelCount">0</strong><small>Channels</small></div><div><strong id="serverSettingsRoleCount">0</strong><small>Ranks</small></div></div></section></div><div id="modalError" class="error"></div><div class="server-settings-actions"><button id="saveServerSettings" class="primary-btn">Save changes</button><button id="deleteServer" class="modal-danger" type="button">Delete server</button></div>';
  els.modalBody.innerHTML = '<div class="server-settings-tabs" role="tablist"><button type="button" class="active" data-server-tab="overview">Overview</button><button type="button" data-server-tab="appearance">Appearance</button><button type="button" data-server-tab="community">Community</button><button type="button" data-server-tab="safety">Safety</button></div><div class="server-settings-preview"><div id="serverSettingsPreviewBanner" class="server-settings-preview-banner"></div><div class="server-settings-preview-body"><span id="serverSettingsPreviewIcon"></span><div><strong id="serverSettingsPreviewName"></strong><small id="serverSettingsPreviewDescription"></small></div></div></div><div class="server-settings-pages"><section data-server-page="overview"><label class="modal-label" for="settingsServerName">Server name</label><input id="settingsServerName" class="modal-input" maxlength="32"><label class="modal-label" for="settingsDescription">Description</label><textarea id="settingsDescription" class="modal-input server-settings-description" maxlength="160" rows="3" placeholder="What is this server about?"></textarea><label class="modal-label" for="settingsWelcome">Welcome message</label><textarea id="settingsWelcome" class="modal-input server-settings-description" maxlength="240" rows="3" placeholder="Shown to members when they join"></textarea></section><section data-server-page="appearance" hidden><label class="modal-label" for="settingsAccent">Accent color</label><input id="settingsAccent" class="modal-color" type="color"><label class="modal-label" for="settingsIcon">Server icon</label><input id="settingsIcon" class="profile-file" type="file" accept="image/*"><label class="modal-label" for="settingsBanner">Server banner</label><input id="settingsBanner" class="profile-file" type="file" accept="image/*"><label class="modal-label" for="settingsBannerPosition">Banner position</label><select id="settingsBannerPosition" class="modal-input"><option value="left">Left</option><option value="center">Center</option><option value="right">Right</option></select></section><section data-server-page="community" hidden><label class="server-settings-toggle"><span><strong>Public discovery</strong><small>Allow this server to appear in discovery</small></span><input id="settingsVisibility" type="checkbox"></label><label class="server-settings-toggle"><span><strong>Join approval</strong><small>Review members before they can enter</small></span><input id="settingsJoinApproval" type="checkbox"></label><label class="server-settings-toggle"><span><strong>All-message notifications</strong><small>Notify members for regular server messages</small></span><input id="settingsNotifications" type="checkbox"></label><label class="modal-label" for="settingsSlowmode">Channel slowmode</label><select id="settingsSlowmode" class="modal-input"><option value="0">Off</option><option value="5">5 seconds</option><option value="15">15 seconds</option><option value="30">30 seconds</option><option value="60">1 minute</option></select></section><section data-server-page="safety" hidden><label class="server-settings-toggle"><span><strong>Age-restricted community</strong><small>Mark the server as mature or 18+</small></span><input id="settingsNsfw" type="checkbox"></label><label class="server-settings-toggle"><span><strong>Invite-only joins</strong><small>Require an invite code for every join</small></span><input id="settingsInviteOnly" type="checkbox"></label><div class="server-settings-stat-grid"><div><strong id="serverSettingsMemberCount">0</strong><small>Members</small></div><div><strong id="serverSettingsChannelCount">0</strong><small>Channels</small></div><div><strong id="serverSettingsRoleCount">0</strong><small>Ranks</small></div></div></section></div><div id="modalError" class="error"></div><div class="server-settings-actions"><button id="saveServerSettings" class="primary-btn">Save changes</button><button id="deleteServer" class="modal-danger" type="button">Delete server</button></div>';
  const boostTab=document.createElement('button');
  boostTab.type='button';
  boostTab.dataset.serverTab='boost';
  boostTab.textContent='Server Boost';
  const safetyTab=els.modalBody.querySelector('[data-server-tab="safety"]');
  safetyTab?.before(boostTab);
  const leaveServerButton=document.createElement('button');
  leaveServerButton.id='leaveServerFromSettings';
  leaveServerButton.type='button';
  leaveServerButton.className='modal-secondary';
  leaveServerButton.textContent='Leave server';
  leaveServerButton.onclick=()=>openLeaveServerConfirm(server);
  document.getElementById('deleteServer').before(leaveServerButton);
  const boostPage=document.createElement('section');
  boostPage.dataset.serverPage='boost';
  boostPage.hidden=true;
  const rankedChannels=channels().filter(channel=>channel.type==='ranked');
  boostPage.innerHTML='<label class="server-settings-toggle"><span><strong>Enable Server Boost</strong><small>Players pay 100 Shop Currency or 10,000 Sektorium</small></span><input id="settingsBoostEnabled" type="checkbox"></label><label class="modal-label" for="settingsBoostTitle">Boost name</label><input id="settingsBoostTitle" class="modal-input" maxlength="32" placeholder="Supporter Boost"><label class="modal-label" for="settingsBoostDescription">Perks description</label><textarea id="settingsBoostDescription" class="modal-input server-settings-description" maxlength="160" rows="3" placeholder="Unlock the ranked channel and supporter emoji"></textarea><label class="modal-label" for="settingsBoostEmojiFile">Custom emoji image</label><div class="server-boost-emoji-upload"><img id="settingsBoostEmojiPreview" alt="Boost emoji preview" hidden><label class="sektor-file-button">Choose emoji image<input id="settingsBoostEmojiFile" type="file" accept="image/png,image/jpeg,image/webp,image/gif"></label><small>PNG, JPG, WebP, or GIF · resized to 32×32</small></div><input id="settingsBoostEmoji" type="hidden" maxlength="200000"><div class="server-settings-balance-grid"><label>Rank name<input id="settingsBoostRank" class="modal-input" maxlength="100" placeholder="Server Booster"></label><label>Rank color<input id="settingsBoostRankColor" class="modal-color" type="color" value="#65e6ad"></label></div><label class="modal-label" for="settingsBoostChannel">Ranked channel</label><select id="settingsBoostChannel" class="modal-input"><option value="">All ranked channels</option>'+rankedChannels.map(channel=>'<option value="'+esc(channel.id)+'">'+esc(channel.name)+'</option>').join('')+'</select><small class="modal-copy">Boosted players receive this real server rank and standard-size custom emoji.</small>';
  els.modalBody.querySelector('[data-server-page="safety"]')?.before(boostPage);
  if (!isServerOwner()&&!isGlobalOwner()) document.getElementById('deleteServer').hidden=true;
  const nameInput = document.getElementById('settingsServerName');
  const descriptionInput = document.getElementById('settingsDescription');
  const accentInput = document.getElementById('settingsAccent');
  const welcomeInput=document.getElementById('settingsWelcome');
  const bannerPositionInput=document.getElementById('settingsBannerPosition');
  const visibilityInput=document.getElementById('settingsVisibility');
  const joinApprovalInput=document.getElementById('settingsJoinApproval');
  const notificationsInput=document.getElementById('settingsNotifications');
  const slowmodeInput=document.getElementById('settingsSlowmode');
  const nsfwInput=document.getElementById('settingsNsfw');
  const inviteOnlyInput=document.getElementById('settingsInviteOnly');
  const boostEnabledInput=document.getElementById('settingsBoostEnabled');
  const boostTitleInput=document.getElementById('settingsBoostTitle');
  const boostDescriptionInput=document.getElementById('settingsBoostDescription');
  const boostEmojiInput=document.getElementById('settingsBoostEmoji');
  const boostEmojiFile=document.getElementById('settingsBoostEmojiFile');
  const boostEmojiPreview=document.getElementById('settingsBoostEmojiPreview');
  const boostRankInput=document.getElementById('settingsBoostRank');
  const boostRankColorInput=document.getElementById('settingsBoostRankColor');
  const boostChannelInput=document.getElementById('settingsBoostChannel');
  nameInput.value = server.name || '';
  descriptionInput.value = server.description || '';
  welcomeInput.value=server.welcomeMessage||'';
  accentInput.value = server.accent || '#5865f2';
  bannerPositionInput.value=['left','center','right'].includes(server.bannerPosition)?server.bannerPosition:'center';
  visibilityInput.checked=server.visibility==='public';
  joinApprovalInput.checked=server.joinApproval===true;
  notificationsInput.checked=server.defaultNotifications!==false;
  slowmodeInput.value=String(Math.max(0,Math.min(60,Number(server.slowmode||0))));
  nsfwInput.checked=server.nsfw===true;
  inviteOnlyInput.checked=server.inviteOnly===true;
  const boost=server.boost&&typeof server.boost==='object'?server.boost:{};
  boostEnabledInput.checked=boost.enabled===true;
  boostTitleInput.value=String(boost.title||'');
  boostDescriptionInput.value=String(boost.description||'');
  boostEmojiInput.value=String(boost.emoji||'');
  if(/^data:image\//i.test(boost.emoji||'')){
    boostEmojiPreview.src=boost.emoji;
    boostEmojiPreview.hidden=false;
  }

  function openLeaveServerConfirm(server) {
    if(!server)return;
    els.modalTitle.textContent='Leave server';
    els.modalBody.innerHTML='<div class="leave-server-confirm"><span>SEKTOR / EXIT</span><strong>Leave '+esc(server.name||'this server')+'?</strong><small>You can rejoin later from Explore or with an invite code.</small><div class="modal-actions"><button id="cancelLeaveServer" class="modal-secondary" type="button">Stay here</button><button id="confirmLeaveServer" class="modal-danger" type="button">Leave server</button></div></div>';
    document.getElementById('cancelLeaveServer').onclick=()=>{els.modal.hidden=true;};
    document.getElementById('confirmLeaveServer').onclick=()=>leaveCurrentServer(server);
    els.modal.hidden=false;
  }
  boostEmojiFile.onchange=async event=>{
    const file=event.target.files?.[0];
    if(!file)return;
    if(file.size>2*1024*1024){document.getElementById('modalError').textContent='Choose an emoji image under 2 MB.';return;}
    if(!/^image\/(?:png|jpeg|webp|gif)$/.test(file.type)){document.getElementById('modalError').textContent='Choose a PNG, JPG, WebP, or GIF emoji.';return;}
    try{
      const source=await new Promise((resolve,reject)=>{
        const reader=new FileReader();
        reader.onload=()=>resolve(reader.result);
        reader.onerror=()=>reject(new Error('Could not read the emoji image.'));
        reader.readAsDataURL(file);
      });
      const resized=await resizeEmojiImage(source);
      boostEmojiInput.value=resized;
      boostEmojiPreview.src=resized;
      boostEmojiPreview.hidden=false;
      document.getElementById('modalError').textContent='';
    }catch(error){
      document.getElementById('modalError').textContent=error.message||'Could not resize the emoji.';
    }
  };
  boostRankInput.value=String(boost.rankName||'Server Booster');
  boostRankColorInput.value=/^#[0-9a-f]{6}$/i.test(boost.rankColor||'')?boost.rankColor:'#65e6ad';
  boostChannelInput.value=String(boost.channelId||'');
  let icon = server.icon || '';
  let banner=server.banner||'';
  let iconReadVersion = 0;
  let iconReadPromise = Promise.resolve(true);
  let bannerReadPromise=Promise.resolve(true);
  document.querySelectorAll('[data-server-tab]').forEach(tab=>{
    tab.onclick=()=>{
      document.querySelectorAll('[data-server-tab]').forEach(item=>item.classList.toggle('active',item===tab));
      document.querySelectorAll('[data-server-page]').forEach(page=>{page.hidden=page.dataset.serverPage!==tab.dataset.serverTab;});
    };
  });
  const updateServerPreview=()=>{
    const name=nameInput.value.trim()||server.name||'Server';
    document.getElementById('serverSettingsPreviewName').textContent=name;
    document.getElementById('serverSettingsPreviewDescription').textContent=descriptionInput.value.trim()||'A Sektor community';
    const previewIcon=document.getElementById('serverSettingsPreviewIcon');
    previewIcon.innerHTML=icon?'<img src="'+esc(icon)+'" alt="">':esc(name.slice(0,2).toUpperCase());
    const previewBanner=document.getElementById('serverSettingsPreviewBanner');
    previewBanner.style.setProperty('--server-preview-accent',accentInput.value);
    previewBanner.style.backgroundImage=banner?'linear-gradient(rgba(5,10,18,.12),rgba(5,10,18,.42)),url('+banner+')':'';
    previewBanner.style.backgroundSize='cover';
    previewBanner.style.backgroundPosition=bannerPositionInput.value+' 50%';
  };
  [nameInput,descriptionInput,accentInput,bannerPositionInput].forEach(input=>input.addEventListener('input',updateServerPreview));
  document.getElementById('settingsIcon').onchange = event => {
    const file = event.target.files[0];
    if (!file) return;
    const readVersion = ++iconReadVersion;
    if (file.size > 2 * 1024 * 1024) {
      document.getElementById('modalError').textContent = 'Choose an icon under 2 MB.';
      iconReadPromise = Promise.resolve(false);
      return;
    }
    if (!file.type.startsWith('image/')) {
      document.getElementById('modalError').textContent = 'Choose an image file for the server icon.';
      iconReadPromise = Promise.resolve(false);
      return;
    }
    const error = document.getElementById('modalError');
    error.textContent = '';
    iconReadPromise = new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => typeof reader.result === 'string'
        ? resolve(reader.result)
        : reject(new Error('Could not read the server icon.'));
      reader.onerror = () => reject(reader.error || new Error('Could not read the server icon.'));
      reader.onabort = () => reject(new Error('Reading the server icon was cancelled.'));
      reader.readAsDataURL(file);
    }).then(result => {
      if (readVersion !== iconReadVersion) return false;
      icon = result;
      updateServerPreview();
      return true;
    }).catch(readError => {
      if (readVersion === iconReadVersion) error.textContent = readError.message || 'Could not read the server icon.';
      return false;
    });
  };
  document.getElementById('settingsBanner').onchange=event=>{
    const file=event.target.files[0];
    if(!file)return;
    if(file.size>2*1024*1024){document.getElementById('modalError').textContent='Choose a banner under 2 MB.';bannerReadPromise=Promise.resolve(false);return;}
    if(!file.type.startsWith('image/')){document.getElementById('modalError').textContent='Choose an image file for the server banner.';bannerReadPromise=Promise.resolve(false);return;}
    document.getElementById('modalError').textContent='';
    bannerReadPromise=new Promise(resolve=>{
      const reader=new FileReader();
      reader.onload=()=>{
        banner=typeof reader.result==='string'?reader.result:'';
        updateServerPreview();
        resolve(!!banner);
      };
      reader.onerror=()=>resolve(false);
      reader.readAsDataURL(file);
    });
  };
  document.getElementById('serverSettingsMemberCount').textContent=String(Object.keys(server.members||{}).length||Object.keys(state.serverMembers||{}).length||0);
  document.getElementById('serverSettingsChannelCount').textContent=String(Object.keys(server.channels||{}).length||0);
  document.getElementById('serverSettingsRoleCount').textContent=String(Object.keys(server.ranks||{}).length||0);
  updateServerPreview();
  document.getElementById('saveServerSettings').onclick = async () => {
    if (!hasServerPermission('manageServer')||state.server?.code!==server.code) return;
    const name = nameInput.value.trim();
    if (!name) { document.getElementById('modalError').textContent = 'Enter a server name.'; return; }
    if (!(await iconReadPromise)||!(await bannerReadPromise)) return;
    const updates={
      name:name.slice(0,32),
      description:descriptionInput.value.trim().slice(0,160),
      welcomeMessage:welcomeInput.value.trim().slice(0,240),
      accent:accentInput.value,
      icon,
      banner,
      bannerPosition:['left','center','right'].includes(bannerPositionInput.value)?bannerPositionInput.value:'center',
      visibility:visibilityInput.checked?'public':'private',
      joinApproval:joinApprovalInput.checked,
      defaultNotifications:notificationsInput.checked,
      slowmode:Math.max(0,Math.min(60,Number(slowmodeInput.value)||0)),
      nsfw:nsfwInput.checked,
      inviteOnly:inviteOnlyInput.checked,
      boost:{
        enabled:boostEnabledInput.checked,
        title:boostTitleInput.value.trim().slice(0,32)||'Server Boost',
        description:boostDescriptionInput.value.trim().slice(0,160)||'Unlock this server rank and supporter perks.',
        emoji:boostEmojiInput.value.trim().slice(0,16),
        rankName:boostRankInput.value.trim().slice(0,100)||'Server Booster',
        rankColor:/^#[0-9a-f]{6}$/i.test(boostRankColorInput.value)?boostRankColorInput.value:'#65e6ad',
        channelId:boostChannelInput.value
      }
    };
    const saveButton=document.getElementById('saveServerSettings');
    saveButton.disabled=true;
    document.getElementById('modalError').textContent='Saving server settings…';
    try {
      const rankedTargets=channels().filter(channel=>channel.type==='ranked');
      rankedTargets.forEach(channel=>{
        if(updates.boost.enabled&&( !updates.boost.channelId||updates.boost.channelId===channel.id)){
          channel.requiredRankName=updates.boost.rankName;
          server.channels[channel.id]={...server.channels[channel.id],requiredRankName:updates.boost.rankName};
        }else if(!updates.boost.enabled){
          delete channel.requiredRankName;
          delete server.channels[channel.id]?.requiredRankName;
        }
      });
      if (server.localOnly) {
        Object.assign(server, updates);
        saveLocalServers(localServers().map(item => item.code === server.code ? server : item));
        const index = state.servers.findIndex(item => item.code === server.code);
        if (index >= 0) Object.assign(state.servers[index], updates);
      } else {
        try{
          await db.ref('serverMeta/' + server.code).update(updates);
          const channelUpdates={};
          rankedTargets.forEach(channel=>{
            if(updates.boost.enabled&&( !updates.boost.channelId||updates.boost.channelId===channel.id)) channelUpdates[channel.id+'/requiredRankName']=updates.boost.rankName;
            else if(!updates.boost.enabled) channelUpdates[channel.id+'/requiredRankName']=null;
          });
          if(Object.keys(channelUpdates).length) await db.ref('serverMeta/'+server.code+'/channels').update(channelUpdates);
        }catch(remoteError){
          server.localOnly=true;
          Object.assign(server,updates);
          saveLocalServers([...localServers().filter(item=>item.code!==server.code),server]);
          const index=state.servers.findIndex(item=>item.code===server.code);
          if(index>=0)Object.assign(state.servers[index],updates,{localOnly:true});
          console.warn('[Sektor] Remote settings save failed; saved this server locally.',remoteError);
        }
      }
      Object.assign(server, updates);
      renderServerRail();
      renderServer();
      els.modal.hidden = true;
    } catch (error) {
      document.getElementById('modalError').textContent = 'Could not save server settings.';
      saveButton.disabled=false;
    }
  };
  document.getElementById('deleteServer').onclick = () => openDeleteServerConfirmation(server);
  els.modal.hidden = false;
}
function openDeleteServerConfirmation(server) {
  if ((!isServerOwner()&&!isGlobalOwner()) || state.server.code !== server.code) return;
  els.modalTitle.textContent = 'Delete server';
  els.modalBody.innerHTML = '<p class="modal-copy">This permanently deletes <strong>' + esc(server.name) + '</strong> and its server data. This cannot be undone.</p><label class="modal-label" for="confirmServerName">Type the server name to confirm</label><input id="confirmServerName" class="modal-input" autocomplete="off"><div id="modalError" class="error"></div><div class="modal-actions"><button id="cancelDeleteServer" class="modal-secondary" type="button">Cancel</button><button id="confirmDeleteServer" class="modal-danger" type="button" disabled>Delete server</button></div>';
  const input = document.getElementById('confirmServerName');
  const confirmButton = document.getElementById('confirmDeleteServer');
  input.oninput = () => { confirmButton.disabled = input.value.trim() !== server.name; };
  document.getElementById('cancelDeleteServer').onclick = openServerSettings;
  confirmButton.onclick = async () => {
    if (!isServerOwner() || state.server.code !== server.code || input.value.trim() !== server.name) return;
    confirmButton.disabled = true;
    try {
      await deleteServer(server);
    } catch (error) {
      document.getElementById('modalError').textContent = 'Could not delete this server. Try again.';
      console.error('[Sektor] Could not delete server.', error);
      confirmButton.disabled = false;
    }
  };
  els.modal.hidden = false;
  input.focus();
}
async function deleteServer(server) {
  if (!server || (!isServerOwner()&&!isGlobalOwner()) || state.server.code !== server.code) throw new Error('Only the global or server owner can delete this server.');
  const code = server.code;
  if (!server.localOnly && !server.metadataMissing) await db.ref('serverMeta/' + code).remove();
  markServerDeleted(code);
  saveLocalServers(localServers().filter(item => String(item.code).toUpperCase() !== String(code).toUpperCase()));
  if (!server.localOnly) {
    const cleanupPaths = ['serverMessages','serverPresence','serverVoice','voiceSignals','serverGames'];
    const cleanupResults = await Promise.allSettled(cleanupPaths.map(path => db.ref(path + '/' + code).remove()));
    const cleanupErrors = cleanupResults.filter(result => result.status === 'rejected');
    if (cleanupErrors.length) {
      console.error('[Sektor] Server metadata was deleted, but some server data could not be cleaned up.', cleanupErrors);
    }
  }
  const joined = JSON.parse(localStorage.getItem('vusServersJoined') || '[]');
  localStorage.setItem('vusServersJoined', JSON.stringify(joined.filter(joinedCode => joinedCode !== code)));
  const messagePrefix = 'vusMessages_' + code + '_';
  const hiddenMessagePrefix = 'vusHiddenMessages_' + safe(state.user.key) + '_' + safe(code) + '_';
  Object.keys(localStorage)
    .filter(key => key.startsWith(messagePrefix) || key.startsWith(hiddenMessagePrefix))
    .forEach(key => localStorage.removeItem(key));
  await clearSubscriptions();
  state.servers = state.servers.filter(item => item.code !== code);
  state.server = null;
  state.channel = '';
  state.editMode = false;
  els.modal.hidden = true;
  renderServerRail();
  clearServer();
  renderMembers({});
  els.ownerTools.hidden = true;
  els.announcement.hidden = true;
  els.ownerComposer.hidden = true;
  els.channelTopic.textContent = '';
  els.channelPermission.textContent = '';
}
function clearServer() {
  closeMessageSearch();
  resetPendingMessages();
  clearTypingPresence();
  activeMessageDraftContext='';
  setMessageDraftStatus('');
  state.channel='';
  unreadChannels={};
  updateUnreadChannelCount();
  els.appView.classList.add('no-server');
  els.serverName.textContent='Select a server';
  els.serverCode.textContent='';
  els.copyServerInvite.hidden=true;
  els.copyInviteStatus.textContent='';
  els.serverSettings.hidden=true;
  if(els.serverBoostPanel)els.serverBoostPanel.hidden=true;
  if(els.serverBoostPanel)els.serverBoostPanel.hidden=true;
  els.editModeBtn.hidden=true;
  els.textChannelsLabel.hidden=true;
  els.textChannels.hidden=true;
  els.voiceChannelsLabel.hidden=true;
  els.voiceChannels.hidden=true;
  els.voiceMembers.hidden=true;
  els.voiceControls.hidden=true;
  els.textChannels.replaceChildren();
  els.voiceChannels.replaceChildren();
  els.ownerTools.hidden=true;
  els.friendHome.hidden=true;
  els.announcement.hidden=true;
  els.ownerComposer.hidden=true;
  els.serverPoll.hidden=true;
  els.rankChoicePanel.hidden=true;
  document.getElementById('notificationPanel').hidden=true;
  els.videoStage.hidden=true;
  els.gamesPanel.hidden=true;
  els.membersList.replaceChildren();
  els.memberCount.textContent='0';
  els.channelHash.textContent='';
  els.channelName.textContent='Welcome to Sektor';
  els.channelTopic.textContent='Create or join a server to start chatting.';
  els.channelPermission.textContent='';
  els.typingIndicator.hidden=true;
  els.dmPresenceStatus.hidden=true;
  els.savedMessagesToggle.hidden=true;
  els.chatSearchToggle.hidden=true;
  els.chatSearchPanel.hidden=true;
  els.jumpToLatest.hidden=true;
  els.messages.hidden=false;
  els.messages.innerHTML='<div class="empty-state"><div class="empty-server-content"><div class="empty-server-mark" aria-hidden="true">S</div><h2>Welcome to Sektor</h2><p>Create a server or join one with an invite to start chatting.</p><div class="empty-server-actions"><button id="emptyCreateServer" class="empty-server-primary" type="button">＋ Create a server</button><button id="emptyJoinServer" class="empty-server-secondary" type="button">↗ Join with invite</button></div></div></div>';
  els.messageForm.hidden=true;
  els.messageInput.placeholder='Select a server to begin';
  els.messages.querySelector('#emptyCreateServer').onclick=openCreateServerModal;
  els.messages.querySelector('#emptyJoinServer').onclick=()=>openJoinServerModal();
}

els.loginTab.onclick = () => { signupMode = false; els.loginTab.classList.add('active'); els.signupTab.classList.remove('active'); els.authSubmit.textContent = 'Log in'; };
els.copyServerInvite.addEventListener('click',copyServerInvite);
els.jumpToLatest.addEventListener('click',()=>{
  els.messages.scrollTop=els.messages.scrollHeight;
  resetPendingMessages();
});
els.messages.addEventListener('scroll',()=>{
  if(els.messages.scrollHeight-els.messages.scrollTop-els.messages.clientHeight<40)resetPendingMessages();
});
els.logout.addEventListener('click', openProfileModal);
els.youtubeOpenBtn.onclick = () => { els.youtubePopup.hidden = false; };
sektorMusicInput.onchange = () => {
  addMusicFiles(sektorMusicInput.files || []);
  sektorMusicInput.value = '';
};
sektorMusicFolderInput.onchange = () => {
  addMusicFiles(sektorMusicFolderInput.files || []);
  sektorMusicFolderInput.value = '';
};
sektorMusicLibraryToggle.onclick = () => {
  const expanded = sektorMusicLibrary.hidden;
  sektorMusicLibrary.hidden = !expanded;
  els.youtubePopup.classList.toggle('sektor-library-open', expanded);
  sektorMusicLibraryToggle.setAttribute('aria-expanded', String(expanded));
  sektorMusicLibraryToggle.textContent = expanded ? 'Hide library' : 'Show library';
};
sektorMusicClear.onclick = clearMusicLibrary;
sektorMusicPlay.onclick = () => {
  if (sektorMusicIndex < 0) {
    if (sektorMusicTracks.length) setMusicTrack(0, true);
    else sektorMusicInput.click();
  } else if (sektorMusicAudio.paused) {
    sektorMusicAudio.play().catch(error => {
      sektorMusicStatus.textContent = error.message || 'Could not start playback.';
    });
  } else sektorMusicAudio.pause();
};
sektorMusicPrevious.onclick = () => {
  if (sektorMusicIndex < 0) return;
  if (sektorMusicAudio.currentTime > 3) {
    sektorMusicAudio.currentTime = 0;
  } else {
    setMusicTrack((sektorMusicIndex - 1 + sektorMusicTracks.length) % sektorMusicTracks.length, true);
  }
};
sektorMusicNext.onclick = playNextMusicTrack;
sektorMusicRepeat.onclick = () => {
  sektorMusicRepeatMode = sektorMusicRepeatMode === 'all' ? 'one' :
    sektorMusicRepeatMode === 'one' ? 'off' : 'all';
  updateMusicRepeatButton();
};
updateMusicRepeatButton();
sektorMusicAudio.addEventListener('play', updateMusicPlayButton);
sektorMusicAudio.addEventListener('pause', updateMusicPlayButton);
sektorMusicAudio.addEventListener('ended', handleMusicEnded);
sektorMusicAudio.addEventListener('loadedmetadata', () => {
  sektorMusicDuration.textContent = formatMusicTime(sektorMusicAudio.duration);
});
sektorMusicAudio.addEventListener('timeupdate', () => {
  const duration = sektorMusicAudio.duration;
  sektorMusicElapsed.textContent = formatMusicTime(sektorMusicAudio.currentTime);
  if (Number.isFinite(duration) && duration > 0) {
    sektorMusicSeek.value = String(Math.round(sektorMusicAudio.currentTime / duration * 1000));
    sektorMusicDuration.textContent = formatMusicTime(duration);
  }
});
sektorMusicAudio.addEventListener('error', () => {
  if (sektorMusicIndex >= 0) sektorMusicStatus.textContent = 'This audio file could not be played by your browser.';
});
sektorMusicSeek.oninput = () => {
  const duration = sektorMusicAudio.duration;
  if (Number.isFinite(duration) && duration > 0) {
    sektorMusicAudio.currentTime = Number(sektorMusicSeek.value) / 1000 * duration;
  }
};
sektorMusicVolume.oninput = () => { sektorMusicAudio.volume = Number(sektorMusicVolume.value); };
sektorMusicAudio.volume = Number(sektorMusicVolume.value);
sektorMusicSpeed.onchange = () => { sektorMusicAudio.playbackRate = Number(sektorMusicSpeed.value); };
els.youtubePopupClose.onclick = closeYoutubePopup;
document.addEventListener('click', event => {
  const eventPath = event.composedPath();
  if (!els.youtubePopup.hidden && !eventPath.includes(els.youtubePopup) && !eventPath.includes(els.youtubeOpenBtn)) {
    closeYoutubePopup();
  }
});
document.addEventListener('keydown', event => { if (event.key === 'Escape' && !els.youtubePopup.hidden) closeYoutubePopup(); });
const youtubePopupCard = els.youtubePopup.querySelector('.youtube-popup-card');
const youtubePopupHeader = els.youtubePopup.querySelector('.youtube-popup-header');
let youtubeDrag = null;
youtubePopupHeader.addEventListener('pointerdown', event => {
  if (event.target.closest('button')) return;
  const rect = youtubePopupCard.getBoundingClientRect();
  youtubeDrag = {offsetX:event.clientX - (rect.left + rect.width / 2), offsetY:event.clientY - rect.top};
  youtubePopupCard.setPointerCapture(event.pointerId);
  youtubePopupCard.classList.add('dragging');
  event.preventDefault();
});
youtubePopupCard.addEventListener('pointermove', event => {
  if (!youtubeDrag) return;
  const rect = youtubePopupCard.getBoundingClientRect();
  const centerX = Math.max(rect.width / 2 + 8, Math.min(window.innerWidth - rect.width / 2 - 8, event.clientX - youtubeDrag.offsetX));
  const top = Math.max(8, Math.min(window.innerHeight - rect.height - 8, event.clientY - youtubeDrag.offsetY));
  youtubePopup.style.left = centerX + 'px';
  youtubePopup.style.top = top + 'px';
  youtubePopup.style.transform = 'translateX(-50%)';
});
const stopYoutubeDrag = () => { youtubeDrag = null; youtubePopupCard.classList.remove('dragging'); };
youtubePopupCard.addEventListener('pointerup', stopYoutubeDrag);
youtubePopupCard.addEventListener('pointercancel', stopYoutubeDrag);
els.signupTab.onclick = () => { signupMode = true; els.signupTab.classList.add('active'); els.loginTab.classList.remove('active'); els.authSubmit.textContent = 'Create account'; };
els.authSubmit.onclick = auth; els.password.onkeydown = event => { if (event.key === 'Enter') auth(); }; els.newServer.onclick = openCreateServerModal; els.joinServer.onclick = openJoinServerModal;
els.messageForm.onsubmit=async event=>{
  event.preventDefault();
  const draftContext=activeMessageDraftContext||messageDraftScope();
  const submittedDraft=els.messageInput.value;
  const submittedServer=state.server;
  const submittedChannel=state.channel;
  persistCurrentMessageDraft();
  const text=els.messageInput.value.trim();
  const channel=channels().find(item=>item.id===state.channel);
  if (!state.server || !channel) return;
  if (!canPostInChannel(channel,{text,image:pendingImage,audio:pendingAudio,fileType:pendingFile?.type,fileName:pendingFile?.name})) {
    showError(channel.type === 'ranked' ? 'An owner-assigned server rank is required to post here.' : channel.type === 'media' ? 'This channel only accepts images, audio, and video.' : 'Posting is disabled in this channel.');
    return;
  }
  if (!text && !pendingImage) return;
  try {
    const payload={id:'local-'+Date.now(),name:state.user.username,avatar:state.user.avatar||'',key:state.user.key,serverTags:{...(state.user.serverTags||{})},text,
      image:pendingImage||'',replyTo,messageStyle:currentMessageStyle(),ts:firebase.database.ServerValue.TIMESTAMP};
    if (state.server.localOnly) {
      const key='vusMessages_'+state.server.code+'_'+safe(state.channel);
      const messages=JSON.parse(localStorage.getItem(key)||'[]');
      payload.ts=Date.now();messages.push(payload);localStorage.setItem(key,JSON.stringify(messages));renderMessage(payload);
    } else await db.ref('serverMessages/'+state.server.code+'/'+safe(state.channel)).push(payload);
    clearMessageDraft(draftContext,submittedDraft);
    if(state.server?.code!==submittedServer?.code||state.channel!==submittedChannel||activeMessageDraftContext!==draftContext||els.messageInput.value!==submittedDraft)return;
    els.messageInput.value='';autosizeMessageInput();pendingImage='';replyTo=null;
    els.messageInput.placeholder='Message #'+(channel.name||'channel');
    els.imageInput.value='';els.imageButton.textContent='＋';els.mentionSuggestions.hidden=true;
  } catch(error) { showError('Could not send that message.'); }
};
els.messageInput.oninput=mentionMatches;els.imageButton.onclick=()=>els.imageInput.click();els.imageInput.onchange=async event=>{const file=event.target.files[0];if(!file)return;if(!file.type.startsWith('image/')){showError('Choose an image file.');return;}try{pendingImage=await resizeImage(file);els.imageButton.textContent='✓';}catch(error){showError('Could not prepare that image.');}};els.publish.onclick=publishAnnouncement;els.addChannel.onclick=openAddChannelModal;els.rank.onclick=openRankModal;
document.getElementById('announcementComposeOpen').addEventListener('click', openAnnouncementComposer);
document.getElementById('announcementComposeClose').addEventListener('click', closeAnnouncementComposer);
document.getElementById('announcementComposeCancel').addEventListener('click', closeAnnouncementComposer);
document.getElementById('notificationFeedForm').addEventListener('submit', addNotificationFeed);
document.getElementById('notificationRefresh').addEventListener('click', () => refreshNotificationChannel(true));
document.getElementById('announcementComposeModal').addEventListener('click', event => {
  if (event.target.id === 'announcementComposeModal') closeAnnouncementComposer();
});
const publishAnnouncementOnEnter = event => {
  if (event.key !== 'Enter' || event.isComposing || event.shiftKey) return;
  event.preventDefault();
  publishAnnouncement();
};
els.announcementInput.addEventListener('keydown', publishAnnouncementOnEnter);
document.getElementById('announcementTag').addEventListener('keydown', publishAnnouncementOnEnter);
els.chatSearchToggle.addEventListener('click',()=>els.chatSearchPanel.hidden?openMessageSearch():closeMessageSearch(true));
els.markAllReadBtn.addEventListener('click',markAllChannelsRead);
els.savedMessagesToggle.addEventListener('click',openSavedMessages);
els.chatSearchInput.addEventListener('input',()=>updateMessageSearch(true,true));
els.chatSearchInput.addEventListener('keydown',event=>{
  if(event.key==='Enter'){event.preventDefault();stepMessageSearch(event.shiftKey?-1:1);}
  else if(event.key==='Escape'){event.preventDefault();closeMessageSearch(true);}
});
els.chatSearchPrevious.addEventListener('click',()=>stepMessageSearch(-1));
els.chatSearchNext.addEventListener('click',()=>stepMessageSearch(1));
els.chatSearchClose.addEventListener('click',()=>closeMessageSearch(true));
document.addEventListener('keydown',event=>{
  if(event.key==='Escape'&&!els.chatSearchPanel.hidden){closeMessageSearch(true);return;}
  if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='f'&&!event.altKey&&els.modal.hidden&&document.getElementById('announcementComposeModal').hidden){
    event.preventDefault();
    openMessageSearch();
    return;
  }
  if(event.key==='Escape'&&!document.getElementById('announcementComposeModal').hidden)closeAnnouncementComposer();
});
els.muteVoice.onclick = () => { if (!state.localStream) return; const track = state.localStream.getAudioTracks()[0]; if (!track) return; track.enabled = !track.enabled; els.muteVoice.textContent = track.enabled ? 'Mute' : 'Unmute'; els.popupMuteBtn.textContent = track.enabled ? 'Mute' : 'Unmute'; };
window.addEventListener('pagehide',()=>{
  if (!useLanBackend||!state.server||!state.voiceChannel||!state.voicePeerId) return;
  const path='serverVoice/'+state.server.code+'/'+safe(state.voiceChannel)+'/'+state.voicePeerId;
  fetch('/api/data?path='+encodeURIComponent(path),{method:'DELETE',keepalive:true}).catch(()=>{});
});
els.joinServer.onclick = () => openJoinServerModal();
els.leaveVoice.onclick = leaveVoice;
els.popupMuteBtn.onclick = () => els.muteVoice.click();
els.popupCameraBtn.onclick = toggleCamera;
els.popupScreenBtn.onclick = () => switchVideoSource('screen');
els.popupStopShareBtn.onclick=stopScreenShare;
els.popupLeaveBtn.onclick = leaveVoice;
els.serverSettings.onclick = openServerSettings;
els.createPollButton.onclick = openPollCreator;
const emojiButton=$('emojiButton');
if(emojiButton) emojiButton.onclick=()=>openEmojiPicker(emojiButton);
document.addEventListener('click',event=>{
  if(!event.target.closest('#emojiPicker')&&!event.target.closest('#emojiButton')){
    const picker=$('emojiPicker');
    if(picker)picker.hidden=true;
  }
});
if(els.exploreBtn) els.exploreBtn.onclick=openExploreServers;
els.modalClose.onclick = () => { els.modal.hidden = true; els.modal.querySelector('.modal-card')?.classList.remove('sektor-shop-modal','sektor-profile-modal','sektor-server-setup-modal','sektor-server-settings-modal','sektor-server-join-modal','explore-server-modal'); applyProfileTheme(); };
els.addFriend.onclick = openFriendModal;
new MutationObserver(()=>{ if(els.modal.hidden) els.modal.querySelector('.modal-card')?.classList.remove('sektor-shop-modal','sektor-profile-modal','sektor-server-setup-modal','sektor-server-settings-modal','sektor-server-join-modal','explore-server-modal'); }).observe(els.modal,{attributes:true,attributeFilter:['hidden']});
new MutationObserver(() => {
  const channelType = document.getElementById('newChannelType');
  if (channelType && !document.getElementById('newChannelAudio')) {
    const label = document.createElement('label');
    label.className = 'audio-channel-option';
    label.innerHTML = '<input id="newChannelAudio" type="checkbox" checked> Allow MP3, WAV, and OGG attachments';
    channelType.parentElement.insertBefore(label, channelType.nextElementSibling);
  }
  const saveChannel = document.getElementById('saveChannel');
  if (saveChannel && !saveChannel.dataset.audioWrapped) {
    const originalSave = saveChannel.onclick;
    saveChannel.dataset.audioWrapped = 'true';
    saveChannel.onclick = async () => {
      const name = document.getElementById('newChannelName').value.trim();
      const audioEnabled = document.getElementById('newChannelAudio').checked;
      await originalSave();
      const id = safe(name.toLowerCase().replace(/\s+/g, '-'));
      const selectedType = document.getElementById('newChannelType').value;
      if (selectedType === 'games' && state.server && !state.server.channels[id]) {
        state.server.channels = state.server.channels || {};
        state.server.channels[id] = {name:name.slice(0,24),type:'text',topic:'[games] Party games for the server.',audio:audioEnabled};
        if (state.server.localOnly) saveLocalServers(localServers().map(server => server.code === state.server.code ? state.server : server));
        renderServer();
        els.modal.hidden = true;
      }
      if (state.server && state.server.channels && state.server.channels[id]) {
        state.server.channels[id].audio = audioEnabled;
        if (state.server.localOnly) saveLocalServers(localServers().map(server => server.code === state.server.code ? state.server : server));
        else await db.ref('serverMeta/' + state.server.code + '/channels/' + id + '/audio').set(audioEnabled);
      }
    };
  }
  if (channelType && !channelType.querySelector('option[value="video"]')) {
    const option = document.createElement('option');
    option.value = 'video';
    option.textContent = 'Video Calls and Streaming · HD camera or screen';
    channelType.insertBefore(option, channelType.querySelector('option[value="announcement"]'));
  }
  if (channelType) {
    [
      ['ranked','Ranked chat · server rank required'],
      ['media','Images, audio, and video only'],
      ['notifications','Website updates · RSS/Atom feeds']
    ].forEach(([value,label]) => {
      if (channelType.querySelector('option[value="' + value + '"]')) return;
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      channelType.insertBefore(option, channelType.querySelector('option[value="announcement"]'));
    });
  }
}).observe(els.modalBody, {childList:true});
els.friendsBtn.onclick = openFriendsArea;
els.friendsBackBtn.onclick = openFriendsArea;
els.editModeBtn.onclick = () => {
  if (!hasServerPermission('manageChannels')) return;
  state.editMode = !state.editMode;
  updateEditModeUi();
  renderServer();
};
els.serverList.addEventListener('click', () => {
  state.editMode = false;
  updateEditModeUi();
  els.friendHome.hidden = true;
});
els.serverList.addEventListener('click', () => { els.friendRequestsPanel.hidden = true; els.friendsDirectory.hidden = true; els.textChannelsLabel.hidden = false; els.textChannels.hidden = false; els.voiceChannelsLabel.hidden = false; els.voiceChannels.hidden = false; els.voiceMembers.hidden = false; els.voiceControls.hidden = false; els.friendsBtn.classList.remove('active'); });
const originalMessageSubmit=els.messageForm.onsubmit;
els.messageForm.onsubmit=async event=>{
  await originalMessageSubmit.call(els.messageForm,event);
  autosizeMessageInput();
};
els.messageInput.addEventListener('input',autosizeMessageInput);
els.messageInput.addEventListener('input',handleMessageTyping);
els.messageInput.addEventListener('input',queueCurrentMessageDraft);
els.messageInput.addEventListener('blur',clearTypingPresence);
els.messageInput.addEventListener('blur',persistCurrentMessageDraft);
els.messageForm.addEventListener('submit',clearTypingPresence,true);
els.messageInput.addEventListener('keydown',event=>{
  if (event.key==='Enter'&&!event.shiftKey&&!event.isComposing) {
    event.preventDefault();
    els.messageForm.requestSubmit();
  }
});
window.addEventListener('resize',autosizeMessageInput);
autosizeMessageInput();
els.messageForm.addEventListener('submit',event=>{
  if (!state.dmFriend) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  sendPrivateMessage(els.messageInput.value.trim());
},true);
els.messageForm.addEventListener('submit',event=>{
  if (state.dmFriend) return;
  const text=els.messageInput.value.trim();
  const moderationCommand=/^\/(?:timeout|untimeout|ban|unban)(?:\s|$)/i.test(text);
  const serverCommand=/^\/(?:vote|nuke)(?:\s|$)/i.test(text);
  const timeout=activeTimeoutForCurrentUser();
  if (!moderationCommand&&!serverCommand&&!timeout) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (moderationCommand) runModerationCommand(text);
  else if (serverCommand) runServerCommand(text);
  else showModerationNotice('You are timed out until '+new Date(timeout.expiresAt).toLocaleString()+'.');
},true);
els.audioButton.addEventListener('click', () => els.audioInput.click());
els.audioInput.addEventListener('change', () => {
  const file = els.audioInput.files[0];
  if (!file) return;
  if (!/^(audio\/(mpeg|wav|ogg)|audio\/x-wav)$/i.test(file.type) && !/\.(mp3|wav|ogg)$/i.test(file.name)) { showError('Choose an MP3, WAV, or OGG file.'); return; }
  if (file.size > maxMessageAttachmentBytes) { showError('Audio files must be 10 MB or smaller.'); return; }
  const reader = new FileReader(); reader.onload = () => { pendingAudio = reader.result; pendingAudioName = file.name; els.audioButton.textContent = '✓'; }; reader.readAsDataURL(file); els.audioInput.value = '';
});
fileButton.onclick = () => fileInput.click();
fileInput.addEventListener('change', () => {
  const file = fileInput.files[0];
  if (!file) return;
  if (file.size > maxMessageAttachmentBytes) { showError('Files must be 10 MB or smaller.'); fileInput.value = ''; return; }
  if (file.type.startsWith('video/') && !isSupportedVideo(file.type, file.name)) { showError('Choose an MP4, WebM, or OGG video.'); fileInput.value = ''; return; }
  const reader = new FileReader();
  reader.onload = () => {
    if (typeof reader.result !== 'string') { showError('Could not prepare that file.'); return; }
    pendingFile = {data:reader.result,name:file.name,type:file.type || 'application/octet-stream'};
    fileButton.textContent = '✓';
  };
  reader.onerror = () => showError('Could not prepare that file.');
  reader.readAsDataURL(file);
});
els.messageForm.addEventListener('submit', async event => {
  if ((!pendingAudio && !pendingFile) || state.dmFriend) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  const text = els.messageInput.value.trim(); const channel = channels().find(item => item.id === state.channel);
  if (!state.server || !channel) return;
  if (!canPostInChannel(channel,{text,image:pendingImage,audio:pendingAudio,fileType:pendingFile?.type,fileName:pendingFile?.name})) {
    showError(channel.type === 'ranked' ? 'An owner-assigned server rank is required to post here.' : channel.type === 'media' ? 'This channel only accepts images, audio, and video.' : 'Posting is disabled in this channel.');
    return;
  }
  if (pendingAudio && channel.audio === false) { showError('Audio attachments are disabled in this channel.'); return; }
  const payload = {id:'local-' + Date.now(),name:state.user.username,avatar:state.user.avatar || '',key:state.user.key,text,
    image:pendingImage || '',audioData:pendingAudio || '',audioName:pendingAudioName || '',
    fileData:pendingFile?.data || '',fileName:pendingFile?.name || '',fileType:pendingFile?.type || '',
    messageStyle:currentMessageStyle(),
    replyTo,ts:firebase.database.ServerValue.TIMESTAMP};
  try {
    if (state.server.localOnly) {
      const key = 'vusMessages_' + state.server.code + '_' + safe(state.channel);
      const messages = JSON.parse(localStorage.getItem(key) || '[]');
      payload.ts = Date.now();
      messages.push(payload);
      localStorage.setItem(key, JSON.stringify(messages));
      renderMessage(payload);
    } else await db.ref('serverMessages/' + state.server.code + '/' + safe(state.channel)).push(payload);
    pendingAudio = ''; pendingAudioName = ''; pendingFile = null; pendingImage = ''; replyTo = null;
    els.audioButton.textContent = '♪'; fileButton.textContent = '▤'; els.imageButton.textContent = '＋';
    els.messageInput.value = ''; fileInput.value = ''; els.audioInput.value = ''; els.imageInput.value = '';
    autosizeMessageInput();
  } catch (error) { showError('Could not send that attachment.'); }
}, true);
new MutationObserver(() => {
  document.querySelectorAll('#messages .message').forEach(item => { if (item.dataset.audioReady) return; const message = messageCache[item.dataset.messageId]; if (!message || !message.audioData) return; item.dataset.audioReady = 'true'; const audio = document.createElement('audio'); audio.controls = true; audio.preload = 'metadata'; audio.src = message.audioData; audio.title = message.audioName || 'Audio attachment'; audio.className = 'message-audio'; item.querySelector('.message-content').appendChild(audio); });
}).observe(els.messages, {childList:true, subtree:true});
(function guardMalformedMessages() {
  const unsafeRenderMessage = renderMessage;
  renderMessage = message => {
    if (!message || typeof message !== 'object') return;
    return unsafeRenderMessage(message);
  };
})();
els.addChannel.onclick = openAddChannelModal;
(function addProfileButton() { els.logout.title = 'Profile (double-click) or log out'; })();
(function restoreSession() {
  try {
    const session = JSON.parse(localStorage.getItem('vusServersSession'));
    if (!session || !session.key) return;
    state.user = session;
    showApp();
    Promise.resolve(syncShopStateFromFirebase()).then(() => {
      localStorage.setItem('vusServersSession', JSON.stringify(state.user));
      Object.assign(state.user, profileCustomizationDefaults(state.user));
    }).catch(() => {});
  } catch (error) {}
})();

// Keep navigation safe when the legacy voice/game handlers are still present.
(function refineSektorNavigation() {
  const originalLeaveVoice = leaveVoice;
  leaveVoice = async function () {
    state.voiceChannel = null;
    return originalLeaveVoice();
  };

  const originalRenderFriendsArea = renderFriendsArea;
  renderFriendsArea = function () {
    originalRenderFriendsArea();
    renderFriendsHome('all');
  };

  function renderFriendsHome(view) {
    if (!els.friendHome) return;
    const pending = state.friendRequests || [];
    const friends = state.friends || [];
    const content = view === 'pending'
      ? pending.map(request => '<div class="friend-home-row"><span class="friend-nav-avatar">' + esc((request.fromUsername || '?').slice(0,2).toUpperCase()) + '</span><span class="friend-home-row-copy"><strong class="friend-home-row-name">' + esc(request.fromUsername || 'Friend request') + '</strong><small class="friend-home-row-status">Incoming friend request</small></span><button class="friend-home-add" type="button" data-request-key="' + esc(request.key) + '">Accept</button></div>').join('')
      : friends.map(friend => { const status=presenceStatusFor(friend.key); return '<button class="friend-home-row" type="button" data-friend-key="' + esc(friend.key) + '">' + friendAvatarMarkup(friend) + '<span class="friend-home-row-copy"><strong class="friend-home-row-name">' + esc(friend.username) + '</strong><small class="friend-home-row-status is-'+status+'">' + presenceStatusLabel(status) + '</small></span></button>'; }).join('');
    els.friendHome.innerHTML = '<div class="friend-home-header"><div><div class="friend-home-title">Friends</div><div class="friend-home-subtitle">Your friends, requests, and private conversations.</div></div><button class="friend-home-add" type="button" data-friend-action="add">Add Friend</button></div><nav class="friend-tabs" aria-label="Friends views"><button class="friend-tab ' + (view === 'all' ? 'active' : '') + '" type="button" data-friend-view="all">All</button><button class="friend-tab ' + (view === 'pending' ? 'active' : '') + '" type="button" data-friend-view="pending">Pending' + (pending.length ? ' (' + pending.length + ')' : '') + '</button><button class="friend-tab ' + (view === 'add' ? 'active' : '') + '" type="button" data-friend-view="add">Add Friend</button></nav>' + (view === 'add' ? '<div class="friend-home-section-title">Find someone</div><div class="friend-home-empty">Search for a username or six-digit ID to send a friend request.</div>' : '<div class="friend-home-section-title">' + (view === 'pending' ? 'Pending requests' : 'Your friends') + '</div><div class="friend-home-list">' + (content || '<div class="friend-home-empty">' + (view === 'pending' ? 'No pending requests.' : 'You do not have any friends yet.') + '</div>') + '</div>');
    if (view === 'all') {
      const online = Object.values(state.onlineUsers || {}).filter(person => person && person.key).sort((a,b)=>Number(a.status==='away')-Number(b.status==='away')||String(a.name||'').localeCompare(String(b.name||'')));
      const onlineRows = online.map(person => { const status=presenceStatusFor(person.key); return '<div class="friend-home-row">' + friendAvatarMarkup({username:person.name,avatar:person.avatar}) + '<span class="friend-home-row-copy"><strong class="friend-home-row-name">' + esc(person.name || 'Unknown') + '</strong><small class="friend-home-row-status is-'+status+'">' + presenceStatusLabel(status) + '</small></span></div>'; }).join('');
      const onlineSection = '<div class="friend-home-section-title">Online &amp; away (' + online.length + ')</div><div class="friend-home-list">' + (onlineRows || '<div class="friend-home-empty">Nobody has Sektor open right now.</div>') + '</div>';
      els.friendHome.querySelector('.friend-tabs').insertAdjacentHTML('afterend', onlineSection);
    }
    els.friendHome.querySelectorAll('[data-friend-view]').forEach(button => { button.onclick = () => renderFriendsHome(button.dataset.friendView); });
    const addButton = els.friendHome.querySelector('[data-friend-action="add"]');
    if (addButton) addButton.onclick = openFriendModal;
    els.friendHome.querySelectorAll('[data-friend-key]').forEach(button => { button.onclick = () => { const friend = friends.find(item => item.key === button.dataset.friendKey); if (friend) openPrivateDm(friend); }; });
    els.friendHome.querySelectorAll('[data-request-key]').forEach(button => { button.onclick = () => { const request = pending.find(item => item.key === button.dataset.requestKey); if (request) acceptFriendRequest(request); }; });
  }

  const originalOpenFriendsArea = openFriendsArea;
  openFriendsArea = async function () {
    await originalOpenFriendsArea();
    if (state.activeView!=='friends'||state.server||state.dmFriend) return;
    els.appView.classList.add('friends-view','friends-home-view');
    if (els.friendHome) els.friendHome.hidden = false;
    if (els.messages) els.messages.hidden = true;
    if (els.messageForm) els.messageForm.hidden = true;
    renderFriendsHome('all');
  };
  els.friendsBtn.onclick = openFriendsArea;
  const refreshFriendRequestsButton=$('refreshFriendRequestsBtn');
  if (refreshFriendRequestsButton) refreshFriendRequestsButton.onclick=()=>loadFriends();
  els.serverList.addEventListener('click', () => {
    if (els.friendHome) els.friendHome.hidden = true;
  });

  const addChannelOwnerOnly=openAddChannelModal;
  openAddChannelModal=()=>{
    openOwnerGatedModal('manageChannels',addChannelOwnerOnly);
    const saveButton=document.getElementById('saveChannel');
    if (saveButton) {
      const save=saveButton.onclick;
      saveButton.onclick=event=>hasServerPermission('manageChannels')?save(event):undefined;
    }
  };
  els.addChannel.onclick=openAddChannelModal;

  const hangoutLink=document.getElementById('hangoutPageLink');
  const hangoutExperience=document.getElementById('hangoutExperience');
  const hangoutFrame=document.getElementById('hangoutExperienceFrame');
  const closeHangoutExperience=()=>{
    if(!hangoutExperience||!hangoutFrame)return;
    hangoutExperience.hidden=true;
    hangoutFrame.src='about:blank';
  };
  document.getElementById('hangoutExperienceClose')?.addEventListener('click',closeHangoutExperience);
  window.addEventListener('message',event=>{
    if(event.origin!==window.location.origin||event.source!==hangoutFrame?.contentWindow||event.data?.type!=='closeSektorHangout')return;
    closeHangoutExperience();
  });
  if(hangoutLink&&hangoutExperience&&hangoutFrame)hangoutLink.addEventListener('click',event=>{
    event.preventDefault();
    const url=new URL(hangoutLink.href,window.location.href);
    if(state.server){
      url.searchParams.set('server',state.server.code);
      if(state.server.name)url.searchParams.set('name',state.server.name);
    }
    url.searchParams.set('embed','sektor');
    hangoutExperience.hidden=false;
    hangoutFrame.src=url.href;
  });

  const renameChannelOwnerOnly=openRenameChannelModal;
  openRenameChannelModal=channel=>{
    openOwnerGatedModal('manageChannels',renameChannelOwnerOnly,channel);
    const saveButton=document.getElementById('saveChannelName');
    if (saveButton) {
      const save=saveButton.onclick;
      saveButton.onclick=event=>hasServerPermission('manageChannels')?save(event):undefined;
    }
  };

  const deleteChannelOwnerOnly=openDeleteChannelModal;
  openDeleteChannelModal=channel=>{
    if (!hasServerPermission('manageChannels')) return;
    deleteChannelOwnerOnly(channel);
    const confirmButton=document.getElementById('confirmDelete');
    if (confirmButton) {
      const confirm=confirmButton.onclick;
      confirmButton.onclick=event=>hasServerPermission('manageChannels')?confirm(event):undefined;
    }
  };

  const rankModalOwnerOnly=openRankModal;
  openRankModal=function() {
    if (!isServerOwner()&&!isGlobalOwner()) return;
    rankModalOwnerOnly();
    const memberSelect=document.getElementById('rankMember');
    const nameInput=document.getElementById('rankName');
    const colorInput=document.getElementById('rankColor');
    const channelInput=document.getElementById('rankManage');
    const announcementInput=document.getElementById('rankAnnounce');
    if (!memberSelect||!nameInput||!channelInput||!announcementInput) return;
    nameInput.maxLength=100;
    nameInput.placeholder='Custom rank name (up to 100 characters)';
    channelInput.closest('label').lastChild.textContent=' Manage channels';
    announcementInput.closest('label').lastChild.textContent=' Publish announcements';
    const extraPermissions=[
      ['manageMessages','rankManageMessages',"Delete messages and timeout members"],
      ['manageServer','rankManageServer','Edit server settings and ban members']
    ];
    announcementInput.closest('label').insertAdjacentHTML('afterend',extraPermissions.map(([,id,label])=>
      '<label class="rank-check"><input id="'+id+'" type="checkbox"> '+label+'</label>').join(''));
    const permissionInputs=Object.fromEntries(extraPermissions.map(([key,id])=>[key,document.getElementById(id)]));
    const refreshPermissions=()=>{
      const existing=state.server.ranks&&state.server.ranks[memberSelect.value];
      const permissions=existing&&existing.permissions||{};
      channelInput.checked=!!(permissions.manageChannels||permissions.manage);
      announcementInput.checked=!!(permissions.manageAnnouncements||permissions.announce);
      Object.entries(permissionInputs).forEach(([key,input])=>{input.checked=!!permissions[key];});
    };
    memberSelect.addEventListener('change',refreshPermissions);
    refreshPermissions();
    const presetPermissions={Moderator:{manageMessages:true},Staff:{manageMessages:true}};
    document.querySelectorAll('[data-rank-preset]').forEach(button=>button.addEventListener('click',()=>{
      const preset=presetPermissions[button.dataset.rankPreset]||{};
      Object.entries(permissionInputs).forEach(([key,input])=>{input.checked=!!preset[key];});
    }));
    document.getElementById('saveRank').onclick=async()=>{
      const memberKey=memberSelect.value;
      const rankName=nameInput.value.trim();
      const permissions={
        manage:channelInput.checked,
        announce:announcementInput.checked,
        manageChannels:channelInput.checked,
        manageAnnouncements:announcementInput.checked,
        ...Object.fromEntries(Object.entries(permissionInputs).map(([key,input])=>[key,input.checked]))
      };
      const error=document.getElementById('modalError');
      if (!isServerOwner()&&!isGlobalOwner()) return;
      if (!memberKey||!rankName) {error.textContent='Choose a member and enter a rank name.';return;}
      const server=state.server;
      const rank={name:rankName.slice(0,100),color:colorInput.value,permissions};
      try {
        server.ranks=server.ranks||{};
        server.ranks[memberKey]=rank;
        if (server.localOnly) saveLocalServers(localServers().map(item=>item.code===server.code?server:item));
        else await db.ref('serverMeta/'+server.code+'/ranks/'+memberKey).set(rank);
        renderMembers(state.serverMembers);
        els.modal.hidden=true;
      } catch(error) {
        document.getElementById('modalError').textContent='Could not save this rank.';
      }
    };
    const clearButton=document.getElementById('clearRank');
    if (clearButton) {
      const clear=clearButton.onclick;
      clearButton.onclick=event=>isServerOwner()?clear(event):undefined;
    }
  };
  els.rank.onclick=openRankModal;
})();

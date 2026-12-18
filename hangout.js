import * as THREE from 'three';
import {VRButton} from 'three/addons/webxr/VRButton.js';

const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
const lanMode = params.get('lan') === '1';
const firebaseApi = globalThis.firebase;
const firebaseReady = !lanMode && !!(firebaseApi?.apps?.length);
const safeKey = value => String(value || '').replace(/[.#$[\]/]/g, '_').slice(0, 80) || 'public';
const session = (() => {
  try { return JSON.parse(localStorage.getItem('vusServersSession') || 'null'); }
  catch { return null; }
})();
const roomCode = String(params.get('server') || 'PUBLIC-LOBBY').trim().toUpperCase().slice(0, 40);
const roomKey = safeKey(roomCode);
const fallbackId = globalThis.crypto?.randomUUID?.() || Math.random().toString(36).slice(2) + Date.now().toString(36);
const accountKey = safeKey(session?.key || localStorage.getItem('hollowGuestId') || (localStorage.setItem('hollowGuestId', fallbackId), fallbackId));
const playerKey = safeKey(accountKey + '_' + fallbackId);
const playerName = String(session?.username || localStorage.getItem('hollowGuestName') || 'Wayfarer').replace(/[<>]/g, '').trim().slice(0, 24) || 'Wayfarer';
const roomRoot = 'serverHangouts/' + roomKey;
const worldSize = 90;
const voiceRange = 34;
const keys = new Set();
const remotePlayers = new Map();
const voicePeers = new Map();
const vrHandControllers = [];
const vrControllerRays = [];
const sektorRaycaster = new THREE.Raycaster();
const resources = [
  {id:'stone_1',kind:'stone',x:-35,z:46,hp:3},{id:'stone_2',kind:'stone',x:-39,z:53,hp:3},
  {id:'crystal_1',kind:'crystal',x:3,z:47,hp:4},{id:'crystal_2',kind:'crystal',x:4,z:55,hp:4},
  {id:'crystal_3',kind:'crystal',x:-4,z:63,hp:4},{id:'scrap_1',kind:'scrap',x:3,z:51,hp:3},
  {id:'scrap_2',kind:'scrap',x:-2,z:67,hp:3},{id:'stone_3',kind:'stone',x:-30,z:57,hp:3},
  {id:'crystal_4',kind:'crystal',x:-38,z:65,hp:4},{id:'scrap_3',kind:'scrap',x:-33,z:69,hp:3},
  {id:'deep_crystal_1',kind:'crystal',x:23,z:53,hp:5},{id:'deep_scrap_1',kind:'scrap',x:26,z:58,hp:3},
  {id:'grotto_stone_1',kind:'stone',x:-53,z:61,hp:3},{id:'grotto_crystal_1',kind:'crystal',x:-52,z:66,hp:4}
];
const monsters = [
  {id:'mireling-a',name:'Mireling',x:22,z:54,homeX:22,homeZ:54,hp:50,maxHp:50,color:0x668269},
  {id:'mireling-b',name:'Mireling',x:-4,z:70,homeX:-4,homeZ:70,hp:50,maxHp:50,color:0x668269},
  {id:'lantern-moth',name:'Lantern moth',x:3,z:75,homeX:3,homeZ:75,hp:38,maxHp:38,color:0xb9914f},
  {id:'mireling-west-a',name:'Cave Mireling',x:-53,z:63,homeX:-53,homeZ:63,hp:50,maxHp:50,color:0x668269},
  {id:'mireling-west-b',name:'Cave Mireling',x:-39,z:71,homeX:-39,homeZ:71,hp:50,maxHp:50,color:0x668269}
];
let database = null;
let playerRef, playersRef, chatRef, worldRef;
let playerData = {x:0,z:0,rotation:0,online:true};
let inventory = loadInventory();
let activeTool = 'pickaxe';
let localStream = null;
let voiceMuted = true;
let scene, camera, renderer, clock, avatar, pickaxeMesh, bombMeshes, campfireLight, vrRig;
let sektorMonitorMesh=null, sektorSpeakerAnchor=null, sektorAudioListener=null, sektorSpeakerAudio=null, sektorAudioElement=null;
let sektorDisplayCanvas=null, sektorDisplayTexture=null;
let sektorComputerOpen=false;
let targetResourceMeshes = new Map();
let monsterMeshes = new Map();
let lookYaw = 0, cameraPitch = .34, cameraDistance = 11;
let pointerLocked = false, dragging = false, lastPointerX = 0, lastPointerY = 0;
let lastPositionWrite = 0, lastVoiceSync = 0, lastMonsterWrite = 0, toastTimer = 0;
let lastChatFilter = 0;
let lastVRTurn = 0;
let localWaveAt = 0;
let vrMovementMode = localStorage.getItem('hollowVRMovement') === 'arm-swing' ? 'arm-swing' : 'joystick';
let previousGtagHandPositions = [null,null];
let playerHealth = 100;
let playerInvulnerableUntil = 0;
let chatNearbyOnly = true;
let destroyed = false;
let worldOwnerKey = playerKey;
let monstersRef = null;
let chatMessages = {};

function loadInventory() {
  try {
    const value = JSON.parse(localStorage.getItem('hollowInventory_' + roomKey + '_' + accountKey) || '{}');
    return {stone:Number(value.stone)||0,crystal:Number(value.crystal)||0,scrap:Number(value.scrap)||0,bombs:Math.max(0,Number.isInteger(value.bombs)?value.bombs:2)};
  } catch { return {stone:0,crystal:0,scrap:0,bombs:2}; }
}
function saveInventory() {
  localStorage.setItem('hollowInventory_' + roomKey + '_' + accountKey, JSON.stringify(inventory));
  renderInventory();
}
function showToast(message) {
  const toast = $('worldToast');
  toast.textContent = message;
  toast.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('visible'), 2300);
}
function openMap() {
  keys.clear();
  $('mobileSprint').setAttribute('aria-pressed','false');
  $('mapDialog').hidden=false;
  updateMapPosition();
}
function closeMap() {
  $('mapDialog').hidden=true;
}
function waveToNearby() {
  localWaveAt=Date.now();
  showToast('You wave hello to the lobby.');
}
function updateWaveAnimation(model,waveAt) {
  const age=Date.now()-Number(waveAt||0);
  model.userData.waveArm.rotation.z=age>=0&&age<1800?-1.05+Math.sin(age*.02)*.38:0;
}
function material(color, roughness=.88, metalness=0, emissive=0) {
  return new THREE.MeshStandardMaterial({color,roughness,metalness,emissive,emissiveIntensity:emissive ? .7 : 0});
}
function addMesh(parent, geometry, mat, x, y, z, options={}) {
  const mesh = new THREE.Mesh(geometry,mat);
  mesh.position.set(x,y,z);
  mesh.castShadow = options.castShadow !== false;
  mesh.receiveShadow = options.receiveShadow !== false;
  if (options.scale) mesh.scale.set(...options.scale);
  parent.add(mesh);
  return mesh;
}
function addLabel(text, parent, y=4, color='#f4eddd') {
  const canvas = document.createElement('canvas');
  canvas.width=512;canvas.height=112;
  const context=canvas.getContext('2d');
  context.fillStyle='rgba(16,21,17,.75)';context.roundRect(6,6,500,100,18);context.fill();
  context.fillStyle=color;context.font='600 35px system-ui';context.textAlign='center';context.textBaseline='middle';
  context.fillText(String(text).slice(0,30),256,56);
  const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=THREE.SRGBColorSpace;
  const sprite=new THREE.Sprite(new THREE.SpriteMaterial({map:texture,transparent:true,depthTest:false}));
  sprite.scale.set(6,1.3,1);sprite.position.set(0,y,0);sprite.renderOrder=10;parent.add(sprite);
  return sprite;
}
function makeAvatar(name, color=0x789278, isLocal=false) {
  const group=new THREE.Group();
  const coat=material(color,.95),dark=material(0x3c453d),skin=material(0xd0b89a),lantern=material(0xd8bc6d,.32,.1,0x73521c);
  addMesh(group,new THREE.CapsuleGeometry(.43,.88,4,8),coat,0,1.03,0);
  addMesh(group,new THREE.SphereGeometry(.35,12,10),skin,0,2.03,0);
  addMesh(group,new THREE.SphereGeometry(.39,10,8),dark,0,2.25,0,{scale:[1,.34,1]});
  const waveArm=new THREE.Group();
  waveArm.position.set(-.47,1.25,0);
  addMesh(waveArm,new THREE.BoxGeometry(.3,.48,.24),dark,0,-.24,0);
  addMesh(waveArm,new THREE.SphereGeometry(.12,8,7),lantern,0,-.5,.08);
  group.add(waveArm);
  addMesh(group,new THREE.BoxGeometry(.3,.48,.24),dark,.57,.82,0);
  for (const side of [-.22,.22]) addMesh(group,new THREE.CylinderGeometry(.13,.15,.46,7),dark,side,.25,0);
  addLabel(name,group,2.85);
  group.userData.name=name;
  group.userData.isLocal=isLocal;
  group.userData.waveArm=waveArm;
  return group;
}
function buildEnvironment() {
  scene = new THREE.Scene();
  scene.background=new THREE.Color(0x777d70);
  scene.fog=new THREE.Fog(0x777d70,62,185);
  camera=new THREE.PerspectiveCamera(62,1,.1,260);
  vrRig=new THREE.Group();
  scene.add(vrRig);
  vrRig.add(camera);
  renderer=new THREE.WebGLRenderer({canvas:$('worldCanvas'),antialias:true,alpha:false});
  renderer.xr.enabled=true;
  renderer.xr.setReferenceSpaceType('local-floor');
  renderer.setPixelRatio(Math.min(window.devicePixelRatio||1,2));
  renderer.outputColorSpace=THREE.SRGBColorSpace;
  renderer.shadowMap.enabled=true;
  renderer.shadowMap.type=THREE.PCFSoftShadowMap;
  const vrButton=VRButton.createButton(renderer,{optionalFeatures:['dom-overlay'],domOverlay:{root:$('xrDomOverlay')}});
  vrButton.id='vrButton';
  document.querySelector('.top-actions')?.appendChild(vrButton);
  for(let index=0;index<2;index++){
    const controller=renderer.xr.getController(index);
    const grip=renderer.xr.getControllerGrip(index);
    vrHandControllers[index]=grip;
    const ray=addMesh(controller,new THREE.CylinderGeometry(.018,.012,.7,6),material(0xd8d49b,.4),0,0,-.35,{castShadow:false});
    ray.rotation.x=Math.PI/2;
    vrControllerRays[index]=ray;
    controller.addEventListener('selectstart',()=>{
      if(sektorComputerOpen)return;
      if(interactWithSektorComputer(controller))return;
      useActiveTool();
    });
    controller.addEventListener('squeezestart',()=>{
      if(index===0)toggleVoice();
      else{
        const nextTool=activeTool==='pickaxe'?'bomb':'pickaxe';
        setTool(nextTool);
        showToast(nextTool==='pickaxe'?'Pickaxe equipped.':'Mine bomb equipped.');
      }
    });
    vrRig.add(controller);
    vrRig.add(grip);
  }
  renderer.xr.addEventListener('sessionstart',()=>{
    previousGtagHandPositions=[null,null];
    if(avatar)avatar.visible=false;
    showToast(vrMovementMode==='arm-swing'?'Arm-swing mode · push off the floor and walls.':'Joystick mode · move with the left stick.');
  });
  renderer.xr.addEventListener('sessionend',()=>{
    previousGtagHandPositions=[null,null];
    if(avatar)avatar.visible=true;
  });
  scene.add(new THREE.HemisphereLight(0xe4e4cb,0x40473a,2));
  const sun=new THREE.DirectionalLight(0xf8d9a1,2.4);
  sun.position.set(-25,40,-18);sun.castShadow=true;sun.shadow.mapSize.set(1024,1024);scene.add(sun);
  scene.add(new THREE.AmbientLight(0x9ca893,.35));
  clock=new THREE.Clock();

  const ground=addMesh(scene,new THREE.CircleGeometry(94,64),material(0x59644b,1),0,-.22,0,{castShadow:false});
  ground.rotation.x=-Math.PI/2;
  const meadow=addMesh(scene,new THREE.CircleGeometry(48,48),material(0x73775c,1),0,-.12,0,{castShadow:false});
  meadow.rotation.x=-Math.PI/2;
  addMesh(scene,new THREE.CircleGeometry(10,36),material(0x625e49,1),0,-.04,0,{castShadow:false}).rotation.x=-Math.PI/2;

  createPath(-7,0,-7,34,0x9a8b6c);
  createPath(9,0,-9,29,0x8a8167);
  createPath(0,0,17,40,0x8a8167);
  createPath(0,0,-6,25,0x9a8b6c);
  createPath(-16,0,16,40,0x8a8167);
  createCabin(-24, -16, 0x7d7159, 'THE WORKSHOP', 0);
  createCabin(21, -17, 0x647365, 'FIELD LAB', -Math.PI/2);
  createCabin(0, 29, 0x565c50, 'OLD MINE', Math.PI);
  createCabin(-34, 29, 0x675a50, 'MUSHROOM MINE', Math.PI);
  createSektorComputerRoom();
  createPavilion(-1, -3);
  createWater(34,28);
  createForest();
  createTunnel(0);
  createTunnel(-34);
  createResourceMeshes();
  createMonsters();
  createCrates(-12,10,6);
  createCrates(12,-18,4);
  const avatarColor=new THREE.Color().setHSL(Math.abs(hashCode(playerKey)%360)/360,.25,.49);
  avatar=makeAvatar(playerName,avatarColor.getHex(),true);
  scene.add(avatar);
  pickaxeMesh=createPickaxe();
  avatar.add(pickaxeMesh);
  pickaxeMesh.position.set(.66,1.1,.42);
  pickaxeMesh.rotation.set(.3,.15,-.9);
  placeFireflies();
  campfireLight=new THREE.PointLight(0xff9a47,3,18);campfireLight.position.set(0,2,0);scene.add(campfireLight);
  buildBombMeshes();
  resize();
  window.addEventListener('resize',resize);
  renderer.setAnimationLoop(animate);
}
function createPath(x,y,z,length,color) {
  const path=addMesh(scene,new THREE.BoxGeometry(2.6,.12,length),material(color,1),x,y+.01,z,{castShadow:false});
  path.rotation.y=Math.atan2(x,z);
}
function createCabin(x,z,color,label,rotation) {
  const group=new THREE.Group();group.position.set(x,0,z);group.rotation.y=rotation;scene.add(group);
  const wood=material(color),trim=material(0x3b3d34),roof=material(0x46483e),stone=material(0x777263),windowMat=new THREE.MeshStandardMaterial({color:0xd19a4f,emissive:0x804d1a,emissiveIntensity:.75});
  addMesh(group,new THREE.BoxGeometry(12,5,.55),wood,0,2.6,-3.72);
  addMesh(group,new THREE.BoxGeometry(.55,5,8),wood,-5.72,2.6,0);
  addMesh(group,new THREE.BoxGeometry(.55,5,8),wood,5.72,2.6,0);
  addMesh(group,new THREE.BoxGeometry(4.65,5,.55),wood,-3.68,2.6,3.72);
  addMesh(group,new THREE.BoxGeometry(4.65,5,.55),wood,3.68,2.6,3.72);
  addMesh(group,new THREE.ConeGeometry(8,3.8,4),roof,0,7,0).rotation.y=Math.PI/4;
  for(const side of [-1,1]){
    addMesh(group,new THREE.BoxGeometry(1.3,1.1,.18),windowMat,side*3,3,4.15);
    addMesh(group,new THREE.BoxGeometry(1.5,2,.22),stone,side*5.9,.9,2.2);
  }
  for(const side of [-1,1]) addMesh(group,new THREE.CylinderGeometry(.34,.45,6,7),trim,side*5.5,3,-3);
  addLabel(label,group,9);
}
function createPavilion(x,z) {
  const group=new THREE.Group();group.position.set(x,0,z);scene.add(group);
  const timber=material(0x514b3d),roof=material(0x746e54);
  for(const [px,pz] of [[-5,-4],[5,-4],[-5,4],[5,4]])addMesh(group,new THREE.CylinderGeometry(.2,.3,5,7),timber,px,2.5,pz);
  addMesh(group,new THREE.ConeGeometry(8.2,3,4),roof,0,6.3,0).rotation.y=Math.PI/4;
  const ring=addMesh(group,new THREE.TorusGeometry(2.6,.13,8,32),material(0x8b6a3b,.3,0,0x75471e),0,.1,0);ring.rotation.x=Math.PI/2;
  addMesh(group,new THREE.CylinderGeometry(1.65,1.8,.22,12),material(0x4f4b40),0,.15,0);
  addLabel('THE COMMONS',group,8);
}
function createSektorComputerRoom() {
  const group=new THREE.Group();
  group.position.set(0,0,-34);
  scene.add(group);
  const shell=material(0x10231a,.4,.5),dark=material(0x07110c,.38,.42);
  const mint=material(0x65e6ad,.3,.2,0x145b39),green=material(0x3ba55d,.35,.15,0x143d25);
  const roof=material(0x0b1710,.46,.42);
  addMesh(group,new THREE.BoxGeometry(16,.3,16),shell,0,-.17,0);
  addMesh(group,new THREE.BoxGeometry(16,6,.45),shell,0,3,-7.8);
  addMesh(group,new THREE.BoxGeometry(.45,6,16),shell,-7.8,3,0);
  addMesh(group,new THREE.BoxGeometry(.45,6,16),shell,7.8,3,0);
  addMesh(group,new THREE.BoxGeometry(15.7,.35,15.7),roof,0,6.12,0);
  for(const x of [-7.55,7.55])addMesh(group,new THREE.BoxGeometry(.12,5.8,.12),mint,x,3,-.4);
  for(const z of [-7.55,7.55])addMesh(group,new THREE.BoxGeometry(15.2,.12,.12),mint,0,5.8,z);
  addMesh(group,new THREE.BoxGeometry(15,.12,.15),green,0,.03,0);
  for(const x of [-5.8,5.8])addMesh(group,new THREE.BoxGeometry(.12,.08,12),mint,x,.04,0,{castShadow:false});
  addMesh(group,new THREE.BoxGeometry(10,.06,.12),mint,0,5.91,0,{castShadow:false});
  addMesh(group,new THREE.BoxGeometry(6.1,.38,.55),dark,0,1.1,-6.35);
  addMesh(group,new THREE.BoxGeometry(.24,1.3,.28),shell,0,.48,-6.35);
  addMesh(group,new THREE.BoxGeometry(5.8,3.35,.34),dark,0,3.55,-7.28);
  sektorDisplayCanvas=document.createElement('canvas');
  sektorDisplayCanvas.width=1024;sektorDisplayCanvas.height=576;
  const context=sektorDisplayCanvas.getContext('2d');
  const gradient=context.createLinearGradient(0,0,1024,576);
  gradient.addColorStop(0,'#07170f');gradient.addColorStop(.58,'#0e281a');gradient.addColorStop(1,'#14351f');
  context.fillStyle=gradient;context.fillRect(0,0,1024,576);
  context.strokeStyle='rgba(101,230,173,.14)';context.lineWidth=1;
  for(let x=0;x<1024;x+=48){context.beginPath();context.moveTo(x,0);context.lineTo(x,576);context.stroke();}
  for(let y=0;y<576;y+=48){context.beginPath();context.moveTo(0,y);context.lineTo(1024,y);context.stroke();}
  context.fillStyle='#65e6ad';context.font='700 36px system-ui';context.fillText('SEKTOR  /  SERVER TERMINAL',58,82);
  context.fillStyle='#f0f7ff';context.font='700 68px system-ui';context.fillText('Your space. Your people.',58,220);
  context.fillStyle='#c1e0cf';context.font='28px system-ui';context.fillText('Aim at the screen and press a controller trigger',58,302);
  context.fillText('or walk up and press E to open Sektor full-size.',58,347);
  context.fillStyle='#65e6ad';context.fillRect(58,397,908,2);
  context.fillStyle='#8be08b';context.font='22px ui-monospace,monospace';context.fillText('VOICE  ·  CHANNELS  ·  MUSIC  ·  COMMUNITY',58,449);
  sektorDisplayTexture=new THREE.CanvasTexture(sektorDisplayCanvas);sektorDisplayTexture.colorSpace=THREE.SRGBColorSpace;
  sektorMonitorMesh=addMesh(group,new THREE.PlaneGeometry(5.45,3.06),new THREE.MeshBasicMaterial({map:sektorDisplayTexture}),0,3.55,-7.095,{castShadow:false});
  sektorMonitorMesh.userData.sektorTerminal=true;
  for(const x of [-5.9,5.9]){
    addMesh(group,new THREE.BoxGeometry(.82,2.2,.76),dark,x,1.24,-6.9);
    for(const y of [.72,1.55]){
      const speaker=addMesh(group,new THREE.CylinderGeometry(.24,.24,.055,24),mint,x,y,-6.49,{castShadow:false});
      speaker.rotation.x=Math.PI/2;
      const center=addMesh(group,new THREE.SphereGeometry(.09,12,10),green,x,y,-6.44,{castShadow:false});
      center.scale.z=.35;
    }
  }
  sektorSpeakerAnchor=new THREE.Group();
  sektorSpeakerAnchor.position.set(0,1.5,-6.8);
  group.add(sektorSpeakerAnchor);
  addMesh(group,new THREE.BoxGeometry(.12,5.4,.15),mint,-7.45,2.8,7.6);
  addMesh(group,new THREE.BoxGeometry(.12,5.4,.15),mint,7.45,2.8,7.6);
  addMesh(group,new THREE.BoxGeometry(15,.14,.18),mint,0,5.5,7.6);
  const light=new THREE.PointLight(0x65e6ad,2.4,22);
  light.position.set(0,4.8,-1);group.add(light);
  const accent=new THREE.PointLight(0x3ba55d,1.8,15);
  accent.position.set(6,3,-4);group.add(accent);
  addLabel('SEKTOR CONTROL ROOM',group,5.55,'#a8e9c5').position.z=4.8;
  createPath(0,0,-18,20,0x426e51);
}
function createWater(x,z) {
  const waterMat=new THREE.MeshStandardMaterial({color:0x597c77,roughness:.27,metalness:.1,transparent:true,opacity:.8});
  const pond=addMesh(scene,new THREE.CircleGeometry(10,40),waterMat,x,-.1,z,{castShadow:false});pond.rotation.x=-Math.PI/2;
  const shore=addMesh(scene,new THREE.TorusGeometry(10,.6,6,48),material(0x8a8b69),x,-.08,z,{castShadow:false});shore.rotation.x=Math.PI/2;
  for(let i=0;i<5;i++){
    const stone=addMesh(scene,new THREE.DodecahedronGeometry(.8,0),material(0x8e8d75),x-5+i*2.5,.15,z+8+Math.sin(i)*.8);
    stone.scale.set(1,.4,.7);
  }
  addLabel('STILLWATER',scene,2.3).position.set(x,2.3,z);
}
function createForest() {
  const trunk=material(0x4b4335),pine=material(0x465747),pineLight=material(0x5c6e4d),rock=material(0x777261);
  for(let i=0;i<115;i++){
    const angle=i*2.399963,rad=42+(i%13)*3.25;
    const x=Math.cos(angle)*rad,z=Math.sin(angle)*rad;
    if(Math.hypot(x,z)<42||Math.hypot(x,z-56)<20)continue;
    const height=4+(i%5)*.8;
    addMesh(scene,new THREE.CylinderGeometry(.22,.42,height,6),trunk,x,height/2-.05,z);
    addMesh(scene,new THREE.ConeGeometry(2.4+(i%3)*.35,height*.78,7),i%4?pine:pineLight,x,height*.8,z);
    if(i%4===0){
      const boulder=addMesh(scene,new THREE.DodecahedronGeometry(1.1+(i%3)*.3,0),rock,x+2,-.12,z+1);
      boulder.scale.y=.7;
    }
  }
}
function createTunnel(centerX) {
  const stone=material(0x504d43),wood=material(0x604e3a),dark=material(0x1d241f);
  const entranceZ=32,startZ=36,length=36;
  const branchDirection=centerX===0?1:-1;
  const branchZ=centerX===0?54:62;
  for(const side of [-1,1]){
    const wallX=centerX+side*7.3;
    if(side===branchDirection){
      const gap=4.5,before=branchZ-gap-startZ,after=startZ+length-(branchZ+gap);
      if(before>0)addMesh(scene,new THREE.BoxGeometry(.8,8,before),dark,wallX,3.5,startZ+before/2);
      if(after>0)addMesh(scene,new THREE.BoxGeometry(.8,8,after),dark,wallX,3.5,branchZ+gap+after/2);
    }else addMesh(scene,new THREE.BoxGeometry(.8,8,length),dark,wallX,3.5,startZ+length/2);
  }
  addMesh(scene,new THREE.BoxGeometry(15,.8,length),dark,centerX,7.2,startZ+length/2);
  addMesh(scene,new THREE.BoxGeometry(15,9,.8),stone,centerX,3.8,startZ+length);
  addMesh(scene,new THREE.BoxGeometry(18,1,5),wood,centerX,4.6,entranceZ);
  for(let i=0;i<6;i++){
    const z=startZ+i*6;
    for(const offset of [-7,7]){
      addMesh(scene,new THREE.BoxGeometry(.8,5,.8),wood,centerX+offset,2.4,z);
      addMesh(scene,new THREE.BoxGeometry(15,.7,.8),wood,centerX,4.8,z);
    }
  }
  addMesh(scene,new THREE.BoxGeometry(3,.8,11),stone,centerX-5,-.05,40);
  addLabel(centerX===0?'KEEP A LANTERN':'MUSHROOM SHAFT',scene,4.5,'#e1c98a').position.set(centerX,5,entranceZ);
  for(const z of [46,59,72]){
    const glow=new THREE.PointLight(centerX===0?0x82c99e:0xb185cb,1.3,18);
    glow.position.set(centerX,3,z);scene.add(glow);
  }
  const crystalMaterial=material(centerX===0?0x83ddb0:0xb78ad5,.32,.18,centerX===0?0x1c8052:0x502d70);
  for(const [offset,z,size]of [[-6,47,.8],[-4,53,1.1],[6,49,1],[5,58,.8],[0,62,1.3],[4,68,.8],[-6,70,.85]]){
    const x=centerX+offset;
    const crystal=addMesh(scene,new THREE.OctahedronGeometry(size,0),crystalMaterial,x,size,z);
    crystal.rotation.set(.15,.55,.3);
    addMesh(scene,new THREE.OctahedronGeometry(size*.55,0),
      material(centerX===0?0xc5f4ce:0xe6c1ed,.2,.1,centerX===0?0x51b36d:0x985eaa),
      x+.08,size+.08,z);
  }
  createMineBranch(centerX,branchDirection,branchZ,centerX===0?'ember':'grotto');
  if(centerX!==0){
    const stem=material(0xc3ac9d,.8),cap=material(0xc88bbf,.55,0,.24);
    for(const [offset,z,size]of [[-4,42,.65],[4,46,.8],[-5,58,.55],[5,64,.72],[-2,72,.5]]){
      addMesh(scene,new THREE.CylinderGeometry(.13,.18,size,7),stem,centerX+offset,size/2,z);
      addMesh(scene,new THREE.SphereGeometry(size*.55,9,7),cap,centerX+offset,size,z);
    }
  }
}
function createMineBranch(centerX,direction,z,kind) {
  const wood=material(kind==='ember'?0x76513a:0x625441);
  const stone=material(kind==='ember'?0x51463c:0x4c5146);
  const dark=new THREE.MeshStandardMaterial({color:kind==='ember'?0x29221e:0x202923,roughness:1,side:THREE.BackSide});
  const galleryLength=17,wallZ=4.5,startX=centerX+direction*6.4,centerGalleryX=startX+direction*galleryLength/2;
  for(const side of [-1,1]){
    addMesh(scene,new THREE.BoxGeometry(galleryLength,5.4,.8),stone,centerGalleryX,2.7,z+side*wallZ);
  }
  addMesh(scene,new THREE.BoxGeometry(galleryLength,.8,10),dark,centerGalleryX,5.5,z);
  const chamberX=centerX+direction*(kind==='grotto'?21:25);
  const dome=addMesh(scene,new THREE.SphereGeometry(9,16,10,0,Math.PI*2,0,Math.PI/2),dark,chamberX,.1,z,{castShadow:false});
  dome.scale.set(1.05,.9,1.12);
  const floor=addMesh(scene,new THREE.CircleGeometry(8,24),material(kind==='ember'?0x584638:0x465747),chamberX,-.12,z,{castShadow:false});
  floor.rotation.x=-Math.PI/2;
  for(let i=0;i<16;i++){
    const angle=i*Math.PI/8;
    if(Math.cos(angle)*-direction>.82&&Math.abs(Math.sin(angle))<.55)continue;
    const radius=8.5,size=1.8+(i%3)*.35;
    const rock=addMesh(scene,new THREE.DodecahedronGeometry(size,0),stone,
      chamberX+Math.cos(angle)*radius,1.45,z+Math.sin(angle)*radius);
    rock.scale.set(1.35,1.15,1.3);
  }
  for(const offset of [0,5,10,15]){
    const supportX=startX+direction*offset;
    for(const side of [-1,1]){
      addMesh(scene,new THREE.CylinderGeometry(.16,.23,4.7,6),wood,supportX,2.35,z+side*4.05);
    }
    addMesh(scene,new THREE.BoxGeometry(.5,.4,9),wood,supportX,4.65,z);
  }
  const chamberStone=kind==='ember'?0x82705b:0x737968;
  for(const [dx,dz,size]of [[-5,-3,1.4],[5,-2,1.1],[-3,5,.9],[4,4,1.3]]){
    const boulder=addMesh(scene,new THREE.DodecahedronGeometry(size,0),material(chamberStone),chamberX+dx,.65,z+dz);
    boulder.scale.set(1.35,.8,1);
  }
  const ore=kind==='ember'
    ?material(0xe4a453,.3,.2,0x9b5019)
    :material(0x87d1a5,.32,.15,0x28633f);
  for(const [dx,dz,size]of [[-2,-4,1.1],[3,-3,1.5],[1,4,1],[-5,2,.8]]){
    const shard=addMesh(scene,new THREE.OctahedronGeometry(size,0),ore,chamberX+dx,size,z+dz);
    shard.scale.set(.8,1.8,.85);
    shard.rotation.z=.12;
  }
  if(kind==='grotto'){
    const stem=material(0xc3ac9d,.8),cap=material(0xc88bbf,.55,0,.24);
    for(const [dx,dz,size]of [[-6,-1,1.2],[6,1,1.5],[-3,5,.9],[4,-5,1.1]]){
      addMesh(scene,new THREE.CylinderGeometry(.18,.25,size,7),stem,chamberX+dx,size/2,z+dz);
      addMesh(scene,new THREE.SphereGeometry(size*.62,9,7),cap,chamberX+dx,size,z+dz);
    }
  }
  const light=new THREE.PointLight(kind==='ember'?0xffa65e:0x9bdfb1,2.2,25);
  light.position.set(chamberX,3.2,z);scene.add(light);
  const name=kind==='ember'?'EMBER VEIN':'MOSS GROTTO';
  addLabel(name,scene,4.5,kind==='ember'?'#f2c58d':'#bde6c8').position.set(chamberX,8.5,z);
}
function createCrates(x,z,count) {
  const group=new THREE.Group();group.position.set(x,0,z);scene.add(group);
  const wood=material(0x786447),dark=material(0x423e31);
  for(let i=0;i<count;i++){
    const px=(i%3)*1.25, pz=Math.floor(i/3)*1.1;
    addMesh(group,new THREE.BoxGeometry(1,1,.95),wood,px,.5,pz);
    addMesh(group,new THREE.BoxGeometry(1.05,.12,1),dark,px,1.02,pz);
    addMesh(group,new THREE.BoxGeometry(.12,1.05,1.02),dark,px,.5,pz);
  }
}
function createResourceMeshes() {
  const definitions={stone:{color:0x99978a,geometry:new THREE.DodecahedronGeometry(.95,0)},crystal:{color:0x76c99c,geometry:new THREE.OctahedronGeometry(.9,0)},scrap:{color:0xb98a57,geometry:new THREE.IcosahedronGeometry(.9,0)}};
  for(const node of resources){
    const def=definitions[node.kind],group=new THREE.Group();group.position.set(node.x,0,node.z);
    const rock=addMesh(group,def.geometry,material(def.color,.55,.08,node.kind==='crystal'?0x16412c:0),0,.85,0);
    rock.scale.set(1.2,.75,.9);
    rock.rotation.set(.1,.4,.13);
    if(node.kind==='crystal')addMesh(group,new THREE.OctahedronGeometry(.52,0),material(0xb9f1c5,.3,.1,0x428f59),.28,1.5,.16);
    if(node.kind==='scrap'){
      const shard=addMesh(group,new THREE.BoxGeometry(1.2,.18,.28),material(0x706b5a,.45,.35),-.12,1.5,.2);shard.rotation.z=.45;
    }
    group.userData={nodeId:node.id,nodeKind:node.kind};
    scene.add(group);targetResourceMeshes.set(node.id,group);
  }
}
function createMonsters() {
  for(const monster of monsters){
    const group=new THREE.Group();group.position.set(monster.x,0,monster.z);
    const body=material(monster.color,.9),dark=material(0x303a32),eye=material(0xe5bd67,.25,0,0xb58124);
    addMesh(group,new THREE.SphereGeometry(.8,10,8),body,0,1.1,0,{scale:[1.2,.8,1]});
    for(const side of [-1,1]){
      addMesh(group,new THREE.SphereGeometry(.3,8,7),body,side*.62,.58,.12);
      addMesh(group,new THREE.SphereGeometry(.14,8,8),dark,side*.3,1.6,.53);
      addMesh(group,new THREE.SphereGeometry(.07,8,8),eye,side*.3,1.6,.63);
      addMesh(group,new THREE.CylinderGeometry(.07,.1,.7,6),dark,side*.37,.24,0,{scale:[1,1,.7]});
    }
    const label=addLabel(monster.name,group,2.25,'#ded1aa');
    group.userData={monsterId:monster.id,label};
    scene.add(group);monsterMeshes.set(monster.id,group);
  }
}
function createPickaxe() {
  const group=new THREE.Group(),handle=material(0x765c3c),metal=material(0xc0ad7b,.36,.48);
  addMesh(group,new THREE.CylinderGeometry(.07,.08,1.25,7),handle,0,-.2,0).rotation.z=-.2;
  addMesh(group,new THREE.BoxGeometry(.92,.14,.17),metal,0,.39,0);
  const ends=addMesh(group,new THREE.ConeGeometry(.12,.48,5),metal,.4,.39,0);ends.rotation.z=-Math.PI/2;
  addMesh(group,new THREE.ConeGeometry(.12,.48,5),metal,-.4,.39,0).rotation.z=Math.PI/2;
  return group;
}
function placeFireflies() {
  const geometry=new THREE.SphereGeometry(.055,5,4),mat=new THREE.MeshBasicMaterial({color:0xf0cd73});
  const lights=new THREE.InstancedMesh(geometry,mat,55),dummy=new THREE.Object3D();
  for(let i=0;i<55;i++){
    const angle=i*2.399,rad=6+(i%9)*3;
    dummy.position.set(Math.cos(angle)*rad,.55+(i%5)*.42,Math.sin(angle)*rad);
    dummy.updateMatrix();lights.setMatrixAt(i,dummy.matrix);
  }
  lights.userData.fireflies=true;scene.add(lights);
}
function buildBombMeshes() {
  bombMeshes=new THREE.Group();scene.add(bombMeshes);
}
function resize() {
  const view=$('worldView');
  if(!renderer||!view)return;
  const width=view.clientWidth,height=view.clientHeight;
  if(!width||!height)return;
  renderer.setSize(width,height,false);
  camera.aspect=width/height;camera.updateProjectionMatrix();
}
function hashCode(value) {
  let hash=0;for(let i=0;i<value.length;i++)hash=((hash<<5)-hash+value.charCodeAt(i))|0;
  return hash;
}
function setCamera() {
  if(!avatar)return;
  if(renderer.xr.isPresenting){
    vrRig.position.set(playerData.x,0,playerData.z);
    vrRig.rotation.y=lookYaw;
    camera.position.set(0,0,0);
    camera.rotation.set(0,0,0);
    return;
  }
  vrRig.position.set(0,0,0);
  vrRig.rotation.set(0,0,0);
  const target=new THREE.Vector3(playerData.x,1.2,playerData.z);
  const horizontal=Math.cos(cameraPitch)*cameraDistance;
  camera.position.set(target.x+Math.sin(lookYaw)*horizontal,target.y+Math.sin(cameraPitch)*cameraDistance,target.z+Math.cos(lookYaw)*horizontal);
  camera.lookAt(target.x,target.y+1.05,target.z);
}
function animate() {
  if(destroyed||!renderer)return;
  const delta=Math.min(clock.getDelta(),.05),now=performance.now();
  movePlayer(delta);
  updateControllerRays();
  if(avatar){
    avatar.position.set(playerData.x,0,playerData.z);
    avatar.rotation.y=playerData.rotation;
    const bob=Math.sin(now*.006)*.035;
    avatar.position.y=bob;
    updateWaveAnimation(avatar,localWaveAt);
    if(activeTool==='pickaxe')pickaxeMesh.visible=true;
    else pickaxeMesh.visible=false;
  }
  updateRemotePlayers(delta);
  updateMonsters(delta,now);
  updateVoiceVolumes();
  updateLocation();
  if(now-lastPositionWrite>140)publishPosition();
  if(now-lastVoiceSync>900)syncVoicePeers();
  if(now-lastMonsterWrite>1200)publishMonsterState();
  if(now-lastChatFilter>500){lastChatFilter=now;renderChatMessages(chatMessages);}
  if(campfireLight)campfireLight.intensity=2.7+Math.sin(now*.006)*.55;
  setCamera();
  renderer.render(scene,camera);
}
function movePlayer(delta) {
  if(sektorComputerOpen)return;
  let forward=Number(keys.has('KeyW')||keys.has('ArrowUp'))-Number(keys.has('KeyS')||keys.has('ArrowDown'));
  let side=Number(keys.has('KeyD')||keys.has('ArrowRight'))-Number(keys.has('KeyA')||keys.has('ArrowLeft'));
  const isXR=renderer.xr.isPresenting;
  const speed=!isXR&&(keys.has('ShiftLeft')||keys.has('ShiftRight'))?13.5:9;
  const armSwing=isXR&&vrMovementMode==='arm-swing';
  let dx=0,dz=0;
  if(isXR){
    const sources=Array.from(renderer.xr.getSession()?.inputSources||[]);
    const right=sources.find(source=>source.handedness==='right'&&source.gamepad);
    if(right){
      const axes=right.gamepad.axes,start=axes.length>=4?2:0,turn=axes[start]||0,now=performance.now();
      if(Math.abs(turn)>.78&&now-lastVRTurn>520){
        lookYaw-=Math.sign(turn)*Math.PI/4;
        lastVRTurn=now;
      }
    }
    if(armSwing){
      forward=0;side=0;
      ({x:dx,z:dz}=getArmSwingMovement(delta));
    }else{
      const left=sources.find(source=>source.handedness==='left'&&source.gamepad);
      if(left){
        const axes=left.gamepad.axes,start=axes.length>=4?2:0;
        side=Math.abs(axes[start]||0)>.16?axes[start]:0;
        forward=Math.abs(axes[start+1]||0)>.16?-(axes[start+1]||0):0;
      }
    }
  }
  if(!armSwing){
    if(!forward&&!side)return;
    const magnitude=Math.hypot(forward,side)||1;forward/=magnitude;side/=magnitude;
    if(isXR){
      const direction=new THREE.Vector3();
      renderer.xr.getCamera(camera).getWorldDirection(direction);
      direction.y=0;direction.normalize();
      dx=(direction.x*forward-direction.z*side)*speed*delta;
      dz=(direction.z*forward+direction.x*side)*speed*delta;
    }else{
      const angle=lookYaw;
      dx=(-Math.sin(angle)*forward+Math.cos(angle)*side)*speed*delta;
      dz=(-Math.cos(angle)*forward-Math.sin(angle)*side)*speed*delta;
    }
  }
  if(!dx&&!dz)return;
  const nextX=playerData.x+dx,nextZ=playerData.z+dz;
  if(Math.hypot(nextX,nextZ)<worldSize-5&&!collides(nextX,nextZ)){
    playerData.x=nextX;playerData.z=nextZ;
    playerData.rotation=Math.atan2(dx,dz);
  }
}
function getArmSwingMovement(delta) {
  let x=0,z=0;
  const cos=Math.cos(lookYaw),sin=Math.sin(lookYaw);
  for(let index=0;index<vrHandControllers.length;index++){
    const controller=vrHandControllers[index];
    if(!controller)continue;
    const hand=controller.position,previous=previousGtagHandPositions[index];
    previousGtagHandPositions[index]=hand.clone();
    if(!previous)continue;
    const worldPosition=controller.getWorldPosition(new THREE.Vector3());
    if(hand.y>.22&&!collides(worldPosition.x,worldPosition.z))continue;
    const handX=hand.x-previous.x,handZ=hand.z-previous.z;
    x-=handX*cos+handZ*sin;
    z-=-handX*sin+handZ*cos;
  }
  const distance=Math.hypot(x,z),maxDistance=delta*8;
  if(distance>maxDistance&&distance>0){x*=maxDistance/distance;z*=maxDistance/distance;}
  return {x,z};
}
function collides(x,z) {
  const cabins=[{x:-24,z:-16,w:7,d:5},{x:21,z:-17,w:5,d:7},{x:0,z:29,w:9,d:8,mine:true},{x:-34,z:29,w:9,d:8,mine:true}];
  if(cabins.some(item=>Math.abs(x-item.x)<item.w&&Math.abs(z-item.z)<item.d&&
    !(item.mine&&Math.abs(x-item.x)<2.5)))return true;
  if(z<-26&&z>-42&&(x<-7.3||x>7.3))return true;
  if(z<-41.2&&Math.abs(x)<7.3)return true;
  if(x>23&&x<45&&z>18&&z<39)return true;
  return false;
}
function updateRemotePlayers(delta) {
  const t=1-Math.exp(-delta*9);
  for(const [key,entry]of remotePlayers){
    const data=entry.data;
    entry.mesh.position.x=THREE.MathUtils.lerp(entry.mesh.position.x,Number(data.x)||0,t);
    entry.mesh.position.z=THREE.MathUtils.lerp(entry.mesh.position.z,Number(data.z)||0,t);
    entry.mesh.rotation.y=Number(data.rotation)||0;
    entry.mesh.position.y=Math.sin(performance.now()*.004+entry.offset)*.03;
    updateWaveAnimation(entry.mesh,data.waveAt);
  }
}
function updateMonsters(delta,now) {
  for(const monster of monsters){
    const model=monsterMeshes.get(monster.id);
    if(!model)continue;
    if(monster.hp<=0){model.visible=false;continue;}
    const target=monsterTarget(monster);
    const homeDistance=Math.hypot(monster.x-monster.homeX,monster.z-monster.homeZ);
    if(target&&Math.hypot(target.x-monster.x,target.z-monster.z)<24&&homeDistance<18){
      const angle=Math.atan2(target.x-monster.x,target.z-monster.z);
      const speed=.7;
      monster.x+=Math.sin(angle)*speed*delta;monster.z+=Math.cos(angle)*speed*delta;
      model.rotation.y=angle;
      if(target.key===playerKey&&Math.hypot(target.x-monster.x,target.z-monster.z)<2.1)damagePlayer(monster,now);
    }else{
      monster.x=THREE.MathUtils.clamp(monster.x+Math.sin(now*.0003+hashCode(monster.id))*delta*.12,monster.homeX-18,monster.homeX+18);
      monster.z=THREE.MathUtils.clamp(monster.z+Math.cos(now*.00025+hashCode(monster.id))*delta*.12,monster.homeZ-18,monster.homeZ+18);
    }
    model.position.set(monster.x,Math.sin(now*.003+hashCode(monster.id))*.08,monster.z);
  }
}
function damagePlayer(monster,now) {
  if(now<playerInvulnerableUntil)return;
  playerInvulnerableUntil=now+1450;
  playerHealth=Math.max(0,playerHealth-25);
  const dx=playerData.x-monster.x,dz=playerData.z-monster.z;
  const distance=Math.hypot(dx,dz)||1;
  playerData.x=THREE.MathUtils.clamp(playerData.x+dx/distance*2.7,-worldSize+5,worldSize-5);
  playerData.z=THREE.MathUtils.clamp(playerData.z+dz/distance*2.7,-worldSize+5,worldSize-5);
  renderHealth();
  if(playerHealth===0){
    playerData.x=0;playerData.z=0;playerHealth=100;playerInvulnerableUntil=now+3000;
    renderHealth();
    showToast('A creature caught you. You made it back to the Commons.');
  }else{
    showToast(monster.name+' struck! Keep moving · '+playerHealth+' HP');
  }
}
function renderHealth() {
  const fill=$('healthFill'),value=$('healthValue');
  if(!fill||!value)return;
  value.textContent=String(playerHealth);
  fill.style.width=playerHealth+'%';
  fill.style.background=playerHealth<=35?'#e77b72':playerHealth<=65?'#e5b46d':'#8bc59a';
}
function monsterTarget(monster) {
  const targets=[{key:playerKey,x:playerData.x,z:playerData.z},...Array.from(remotePlayers,([key,item])=>({key,x:Number(item.data.x)||0,z:Number(item.data.z)||0}))];
  return targets.map(target=>({...target,distance:Math.hypot(target.x-monster.x,target.z-monster.z)})).sort((a,b)=>a.distance-b.distance)[0];
}
function updateLocation() {
  const {x,z}=playerData;
  let name='THE COMMONS',hint='A quiet place to meet';
  if(Math.abs(x)<8&&z<-26&&z>-42){name='SEKTOR CONTROL ROOM';hint='A futuristic place to connect and play music';}
  else if(x<-20&&z>27){name='MUSHROOM MINE';hint='Purple crystals glow in the abandoned shaft';}
  else if(z>27&&Math.abs(x)<11){name='OLD MINE';hint='Lanterns on — the tunnels go deeper';}
  else if(z>=46){name='THE DEEP';hint='Gather what the stone has kept';}
  else if(x<-16&&z<-8){name='WORKSHOP';hint='Old tools, warm lights';}
  else if(x>13&&z<-8){name='FIELD LAB';hint='Notes from the surface';}
  else if(x>25&&z>18){name='STILLWATER';hint='A breath by the water';}
  const threat=monsters.filter(monster=>monster.hp>0)
    .map(monster=>({...monster,distance:Math.hypot(monster.x-x,monster.z-z)}))
    .sort((a,b)=>a.distance-b.distance)[0];
  const danger=!!threat&&threat.distance<16;
  $('worldView').classList.toggle('danger-nearby',danger);
  if(danger)hint=threat.distance<5?threat.name+' is close — run!':threat.name+' nearby — keep moving.';
  $('locationName').textContent=name;$('locationHint').textContent=hint;
  updateMapPosition(name);
}
function updateMapPosition(locationName=$('locationName').textContent) {
  const coordinate=value=>24+(THREE.MathUtils.clamp(value,-90,90)+90)/180*232;
  const marker=$('mapPlayer');
  marker.setAttribute('cx',coordinate(playerData.x).toFixed(1));
  marker.setAttribute('cy',coordinate(playerData.z).toFixed(1));
  const positionText=locationName+' · '+Math.round(playerData.x)+', '+Math.round(playerData.z);
  const positionLabel=$('mapPosition');
  if(positionLabel.textContent!==positionText)positionLabel.textContent=positionText;
}
function publishPosition() {
  if(!playerRef)return;
  lastPositionWrite=performance.now();
  const value={id:playerKey,accountKey,name:playerName,x:Math.round(playerData.x*100)/100,z:Math.round(playerData.z*100)/100,rotation:playerData.rotation,online:true,lastSeen:Date.now(),voice:!voiceMuted,waveAt:localWaveAt};
  playerRef.set(value).catch(error=>showToast('Could not update your place in this server.'));
}
function renderInventory() {
  $('stoneCount').textContent=inventory.stone;
  $('crystalCount').textContent=inventory.crystal;
  $('scrapCount').textContent=inventory.scrap;
  $('bombCount').textContent=inventory.bombs;
  $('resourceSummary').textContent=inventory.stone+' stone · '+inventory.crystal+' crystal';
}
function nearestResource() {
  return resources.map(node=>({...node,distance:Math.hypot(node.x-playerData.x,node.z-playerData.z)}))
    .filter(node=>node.distance<4.4).sort((a,b)=>a.distance-b.distance)[0];
}
async function claimResource(node) {
  if(!worldRef)return true;
  const ref=worldRef.child('resources').child(node.id);
  const now=Date.now();
  try {
    if(typeof ref.transaction==='function'){
      let claimed=false;
      const result=await ref.transaction(current=>{
        const cooldown=Number(current?.availableAt)||0;
        if(cooldown>now)return;
        claimed=true;
        return {availableAt:now+75_000,lastMinedBy:accountKey};
      });
      return result.committed&&claimed;
    }
    const snapshot=await ref.get(),current=snapshot.val();
    if(Number(current?.availableAt)>now)return false;
    await ref.set({availableAt:now+75_000,lastMinedBy:accountKey});
    return true;
  } catch(error) {
    showToast('Could not mine this vein. Check your connection.');
    console.error('[The Hollow] Resource claim failed.',error);
    return false;
  }
}
async function usePickaxe() {
  const node=nearestResource();
  if(!node){showToast('Find a stone, crystal, or scrap pile in the mine.');return;}
  pickaxeMesh.rotation.x=-1.05;setTimeout(()=>{if(pickaxeMesh)pickaxeMesh.rotation.x=.3;},180);
  const claimed=await claimResource(node);
  if(!claimed){showToast('Someone just mined that vein.');return;}
  const amount=node.kind==='crystal'?1:node.kind==='scrap'?2:2;
  inventory[node.kind]+=amount;saveInventory();
  const group=targetResourceMeshes.get(node.id);if(group)group.visible=false;
  showToast('Found '+amount+' '+(node.kind==='crystal'?'glow crystal':node.kind==='scrap'?'old metal':'stone')+'!');
  setTimeout(()=>{if(group)group.visible=true;},75_000);
}
function setTool(tool) {
  activeTool=tool;
  $('pickaxeButton').classList.toggle('selected',tool==='pickaxe');
  $('bombButton').classList.toggle('selected',tool==='bomb');
}
function useActiveTool() {
  if(activeTool==='pickaxe')usePickaxe();
  else throwBomb();
}
function interactWithSektorComputer(controller) {
  if(!sektorMonitorMesh)return false;
  const origin=controller.getWorldPosition(new THREE.Vector3());
  const direction=controller.getWorldDirection(new THREE.Vector3());
  sektorRaycaster.set(origin,direction);
  if(!sektorRaycaster.intersectObject(sektorMonitorMesh,false).length)return false;
  openSektorComputer();
  return true;
}
function updateControllerRays() {
  if(!renderer.xr.isPresenting)return;
  for(let index=0;index<vrControllerRays.length;index++){
    const ray=vrControllerRays[index],controller=renderer.xr.getController(index);
    if(!ray||!controller)continue;
    const origin=controller.getWorldPosition(new THREE.Vector3());
    const direction=controller.getWorldDirection(new THREE.Vector3());
    sektorRaycaster.set(origin,direction);
    const hit=sektorMonitorMesh&&sektorRaycaster.intersectObject(sektorMonitorMesh,false)[0];
    const distance=hit?hit.distance:.7;
    ray.scale.y=distance/.7;
    ray.position.z=-distance/2;
  }
}
function openSektorComputer() {
  const xrSession=renderer.xr.getSession();
  if(renderer.xr.isPresenting&&!xrSession?.domOverlayState){
    showSektorDisplayNotice();
    showToast('This headset browser cannot display the Sektor computer in VR. Try a WebXR browser with DOM overlay support.');
    return;
  }
  const frame=$('sektorComputerFrame');
  if(!frame.dataset.loaded){
    const url=new URL('./VUS-Servers.html',location.href);
    url.searchParams.set('embed','computer');
    if(roomCode!=='PUBLIC-LOBBY')url.searchParams.set('join',roomCode);
    if(lanMode)url.searchParams.set('lan','1');
    frame.src=url.href;
    frame.dataset.loaded='true';
  }
  if(pointerLocked)document.exitPointerLock();
  $('sektorComputerPanel').hidden=false;
  sektorComputerOpen=true;
  if(sektorAudioListener?.context.state==='suspended'){
    sektorAudioListener.context.resume().catch(error=>console.debug('[The Hollow] Speaker audio could not resume.',error));
  }
}
function showSektorDisplayNotice() {
  if(!sektorDisplayCanvas||!sektorDisplayTexture)return;
  const context=sektorDisplayCanvas.getContext('2d');
  context.fillStyle='#07111d';context.fillRect(0,0,sektorDisplayCanvas.width,sektorDisplayCanvas.height);
  context.fillStyle='#ffb85c';context.font='700 36px system-ui';context.fillText('WEBXR DISPLAY SUPPORT REQUIRED',58,110);
  context.fillStyle='#f0f7ff';context.font='700 52px system-ui';context.fillText('Sektor cannot open here yet.',58,235);
  context.fillStyle='#b9c9e6';context.font='28px system-ui';context.fillText('Use a headset browser that supports WebXR DOM Overlay.',58,315);
  context.fillText('The computer screen needs that feature to show the full app.',58,360);
  sektorDisplayTexture.needsUpdate=true;
}
function closeSektorComputer() {
  $('sektorComputerPanel').hidden=true;
  sektorComputerOpen=false;
}
function connectSektorSpeakers() {
  const frame=$('sektorComputerFrame');
  let audio;
  try{audio=frame.contentDocument?.getElementById('sektorMusicAudio');}
  catch(error){console.warn('[The Hollow] Could not access the Sektor music player.',error);return;}
  if(!audio||audio===sektorAudioElement||!sektorSpeakerAnchor||!camera)return;
  let source;
  let routed=false;
  try{
    if(!sektorAudioListener){
      sektorAudioListener=new THREE.AudioListener();
      camera.add(sektorAudioListener);
    }
    source=sektorAudioListener.context.createMediaElementSource(audio);
    sektorSpeakerAudio=new THREE.PositionalAudio(sektorAudioListener);
    sektorSpeakerAudio.setNodeSource(source);
    routed=true;
    sektorSpeakerAudio.setRefDistance(4);
    sektorSpeakerAudio.setRolloffFactor(1.2);
    sektorSpeakerAnchor.add(sektorSpeakerAudio);
    sektorAudioElement=audio;
    const unlock=()=>{
      if(sektorAudioListener.context.state==='suspended'){
        sektorAudioListener.context.resume().catch(error=>console.debug('[The Hollow] Speaker audio could not resume.',error));
      }
    };
    frame.contentDocument.addEventListener('pointerdown',unlock);
    frame.contentDocument.addEventListener('keydown',unlock);
  }catch(error){
    if(source&&!routed)source.connect(sektorAudioListener.context.destination);
    console.warn('[The Hollow] Sektor music could not route through the room speakers.',error);
  }
}
function throwBomb() {
  if(inventory.bombs<1){showToast('Your satchel is out of mine bombs.');return;}
  inventory.bombs--;saveInventory();
  const direction=new THREE.Vector3();camera.getWorldDirection(direction);
  const destination=new THREE.Vector3(playerData.x,0,playerData.z).add(direction.multiplyScalar(10));
  destination.y=0;
  const event={id:'blast_'+Date.now().toString(36)+'_'+playerKey.slice(-8),x:destination.x,z:destination.z,by:playerName,byKey:playerKey,createdAt:Date.now()};
  const bomb=addMesh(bombMeshes,new THREE.SphereGeometry(.34,10,8),material(0x34362f,.35,.4),playerData.x,1.3,playerData.z);
  addMesh(bomb,new THREE.ConeGeometry(.12,.25,6),material(0xe2a451,.3,0,.8),0,.38,0);
  const started=performance.now();
  const animateBomb=()=>{
    const progress=Math.min(1,(performance.now()-started)/570);
    bomb.position.lerpVectors(new THREE.Vector3(playerData.x,1.3,playerData.z),destination,progress);
    bomb.position.y=1.2+Math.sin(progress*Math.PI)*3.3;
    if(progress<1&&!destroyed){requestAnimationFrame(animateBomb);return;}
    if(bomb.parent)bomb.parent.remove(bomb);
    detonate(event);
    if(worldRef)worldRef.child('blasts').push(event).catch(error=>console.error('[The Hollow] Could not sync mine bomb.',error));
  };
  animateBomb();
}
function detonate(event, applyDamage=true) {
  const fx=new THREE.Group();fx.position.set(Number(event.x)||0,1,Number(event.z)||0);scene.add(fx);
  const flash=new THREE.Mesh(new THREE.SphereGeometry(.3,12,10),new THREE.MeshBasicMaterial({color:0xffd18a,transparent:true,opacity:.85}));
  fx.add(flash);
  const light=new THREE.PointLight(0xffa15c,5,19);fx.add(light);
  let start=performance.now();
  const animateBlast=()=>{
    const t=Math.min(1,(performance.now()-start)/420);
    flash.scale.setScalar(1+t*10);flash.material.opacity=.85*(1-t);light.intensity=5*(1-t);
    if(t<1&&!destroyed)requestAnimationFrame(animateBlast);
    else{flash.geometry.dispose();flash.material.dispose();scene.remove(fx);}
  };
  animateBlast();
  for(const monster of monsters){
    if(Math.hypot(monster.x-event.x,monster.z-event.z)<8&&monster.hp>0){
      if(applyDamage){
        monster.hp=Math.max(0,monster.hp-35);
        const model=monsterMeshes.get(monster.id);if(model&&monster.hp===0)model.visible=false;
        damageMonster(monster,35);
        if(monster.hp===0)showToast('The '+monster.name.toLowerCase()+' scattered into the dark.');
        else showToast('That startled the '+monster.name.toLowerCase()+'!');
      }
    }
  }
}
function exploreNearby() {
  const node=nearestResource();
  if(node){usePickaxe();return;}
  const cabins=[{x:-24,z:-16,name:'Workshop'},{x:21,z:-17,name:'Field Lab'},{x:0,z:29,name:'Old Mine'},{x:0,z:-3,name:'Commons'},{x:0,z:-34,name:'Sektor Control Room'}];
  const closest=cabins.map(item=>({...item,distance:Math.hypot(playerData.x-item.x,playerData.z-item.z)})).sort((a,b)=>a.distance-b.distance)[0];
  if(closest&&closest.distance<9){
    if(closest.name==='Sektor Control Room'){openSektorComputer();return;}
    showToast(closest.name==='Old Mine'?'The old mine is open. The glow-veins are further in.':closest.name+' · A place to take a breather.');
    return;
  }
  if(Math.hypot(playerData.x-34,playerData.z-28)<12){showToast('Stillwater · The water is cold and clear.');return;}
  showToast('The paths lead back to the Commons.');
}
function addChatLine(message,system=false) {
  const row=document.createElement('div');row.className=system?'system-message':'chat-line';
  if(!system){
    const meta=document.createElement('small');meta.textContent=String(message.name||'Wayfarer')+' · '+new Date(Number(message.createdAt)||Date.now()).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});
    const body=document.createElement('span');body.textContent=String(message.text||'').slice(0,180);
    row.append(meta,body);
  }else row.textContent=message;
  $('chatLog').appendChild(row);
  while($('chatLog').children.length>45)$('chatLog').firstElementChild.remove();
}
function renderChatMessages(values) {
  chatMessages=values||{};
    const log=$('chatLog');
    const stickToBottom=log.scrollHeight-log.scrollTop-log.clientHeight<20;
    log.replaceChildren();
  const messages=Object.values(chatMessages).filter(message=>message&&typeof message==='object')
    .sort((a,b)=>(Number(a.createdAt)||0)-(Number(b.createdAt)||0)).slice(-45);
  for(const message of messages){
    if(chatNearbyOnly&&message.key!==playerKey&&Math.hypot((Number(message.x)||0)-playerData.x,(Number(message.z)||0)-playerData.z)>42)continue;
    addChatLine(message);
  }
  if(!log.childElementCount)addChatLine('No one nearby yet. Start a conversation when a friendly face arrives.',true);
  if(stickToBottom)log.scrollTop=log.scrollHeight;
}
async function sendChat(event) {
  event.preventDefault();
  const input=$('chatInput'),text=input.value.trim().slice(0,180);
  if(!text)return;
  input.value='';
  try{
    await chatRef.push({key:playerKey,accountKey,name:playerName,text,x:playerData.x,z:playerData.z,createdAt:Date.now()});
  }catch(error){showToast('Your message could not be sent.');console.error('[The Hollow] Chat send failed.',error);}
}
function renderPeople(players={}) {
  const values=Object.entries(players).filter(([id,data])=>id!==playerKey&&data&&data.online!==false&&Date.now()-Number(data.lastSeen||0)<=25_000)
    .concat([[playerKey,{name:playerName,voice:!voiceMuted,x:playerData.x,z:playerData.z}]]);
  $('onlineCount').textContent=values.length;
  $('peopleCount').textContent=String(values.length).padStart(2,'0');
  const list=$('peopleList');list.replaceChildren();
  for(const [id,data]of values.slice(0,12)){
    const row=document.createElement('div');row.className='person-row';
    const button=document.createElement('button');button.className='person-dot';button.type='button';
    button.textContent=String(data.name||'?').slice(0,1).toUpperCase();button.title=data.name||'Wayfarer';
    const copy=document.createElement('span');copy.className='person-copy';copy.textContent=(id===playerKey?'You · ': '')+(data.name||'Wayfarer');
    const distance=Math.round(Math.hypot(playerData.x-(Number(data.x)||0),playerData.z-(Number(data.z)||0)));
    const status=document.createElement('small');status.className='person-status';status.textContent=id===playerKey?'in the Commons':distance>voiceRange?'wandering farther off':distance<9?'near the fire':'nearby';
    copy.append(document.createElement('br'),status);
    const speaker=document.createElement('span');speaker.className='speaker-mark';speaker.textContent=data.voice?'◖':'';
    row.append(button,copy,speaker);list.appendChild(row);
  }
}
function syncRemotePlayers(players={}) {
  const activeKeys=Object.entries(players)
    .filter(([id,data])=>data&&data.online!==false&&Date.now()-Number(data.lastSeen||0)<=25_000)
    .map(([id])=>id);
  worldOwnerKey=[playerKey,...activeKeys].sort()[0];
  for(const [key,data]of Object.entries(players)){
    if(key===playerKey||!data||data.online===false||Date.now()-Number(data.lastSeen||0)>25_000){
      if(remotePlayers.has(key)){
        scene.remove(remotePlayers.get(key).mesh);remotePlayers.delete(key);closeVoicePeer(key);
      }
      continue;
    }
    let entry=remotePlayers.get(key);
    if(!entry){
      const hue=Math.abs(hashCode(key)%360)/360,color=new THREE.Color().setHSL(hue,.24,.49);
      const mesh=makeAvatar(String(data.name||'Wayfarer'),color.getHex());scene.add(mesh);
      entry={mesh,data,offset:Math.random()*5};remotePlayers.set(key,entry);
    }else{
      entry.data=data;
      if(entry.mesh.userData.name!==data.name){
        scene.remove(entry.mesh);entry.mesh=makeAvatar(String(data.name||'Wayfarer'),0x789278);scene.add(entry.mesh);
      }
    }
  }
  for(const key of remotePlayers.keys())if(!players[key]){scene.remove(remotePlayers.get(key).mesh);remotePlayers.delete(key);closeVoicePeer(key);}
  renderPeople(players);
}
function updateVoiceVolumes() {
  for(const [key,peer]of voicePeers){
    const other=remotePlayers.get(key);
    if(!other||!peer.audio)continue;
    const distance=Math.hypot(playerData.x-(Number(other.data.x)||0),playerData.z-(Number(other.data.z)||0));
    peer.audio.volume=Math.max(0,Math.min(1,1-distance/voiceRange));
    peer.audio.muted=distance>=voiceRange;
  }
}
function voicePairPath(otherKey) {
  return roomRoot+'/voice/'+[playerKey,otherKey].sort().map(safeKey).join('__');
}
async function connectVoicePeer(otherKey) {
  if(!localStream||!globalThis.RTCPeerConnection||voicePeers.has(otherKey))return;
  const path=voicePairPath(otherKey),initiator=playerKey<otherKey;
  const pc=new RTCPeerConnection({iceServers:[{urls:'stun:stun.l.google.com:19302'}]});
  const audio=document.createElement('audio');audio.autoplay=true;audio.playsInline=true;audio.dataset.peer=otherKey;
  $('remoteAudio').appendChild(audio);
  const audioSender=pc.addTrack(localStream.getAudioTracks()[0]||null,localStream);
  const peer={pc,audio,path,initiator,audioSender,candidates:[]};
  voicePeers.set(otherKey,peer);
  pc.ontrack=event=>{audio.srcObject=event.streams[0];audio.play().catch(()=>showToast('Tap the voice button to hear nearby players.'));};
  pc.onicecandidate=event=>{
    if(event.candidate)database.ref(path+'/candidates/'+playerKey).push(event.candidate.toJSON())
      .catch(error=>console.error('[The Hollow] Voice candidate failed.',error));
  };
  pc.onconnectionstatechange=()=>{if(['failed','closed'].includes(pc.connectionState))closeVoicePeer(otherKey);};
  const offerRef=database.ref(path+'/offer'),answerRef=database.ref(path+'/answer');
  const candidateRef=database.ref(path+'/candidates/'+otherKey);
  const onCandidates=snapshot=>{
    const candidate=snapshot.val();if(!candidate)return;
    if(pc.remoteDescription)pc.addIceCandidate(candidate).catch(error=>console.debug('[The Hollow] Ignored ICE candidate.',error));
    else peer.candidates.push(candidate);
  };
  candidateRef.on('child_added',onCandidates);
  peer.unsubscribe=()=>candidateRef.off('child_added',onCandidates);
  const flushCandidates=async()=>{
    while(peer.candidates.length&&pc.remoteDescription)await pc.addIceCandidate(peer.candidates.shift());
  };
  if(initiator){
    answerRef.on('value',async snapshot=>{
      if(snapshot.exists()&&!pc.currentRemoteDescription){
        try{await pc.setRemoteDescription(snapshot.val());await flushCandidates();}
        catch(error){console.error('[The Hollow] Could not accept voice answer.',error);}
      }
    });
    peer.unsubscribeAnswer=()=>answerRef.off('value');
    try{
      const offer=await pc.createOffer();await pc.setLocalDescription(offer);await offerRef.set(pc.localDescription.toJSON());
    }catch(error){showToast('Could not start proximity voice.');console.error('[The Hollow] Voice offer failed.',error);closeVoicePeer(otherKey);}
  }else{
    offerRef.on('value',async snapshot=>{
      if(snapshot.exists()&&!pc.currentRemoteDescription){
        try{
          await pc.setRemoteDescription(snapshot.val());await flushCandidates();
          const answer=await pc.createAnswer();await pc.setLocalDescription(answer);await answerRef.set(pc.localDescription.toJSON());
        }catch(error){console.error('[The Hollow] Could not answer voice call.',error);}
      }
    });
    peer.unsubscribeOffer=()=>offerRef.off('value');
  }
}
function closeVoicePeer(key) {
  const peer=voicePeers.get(key);if(!peer)return;
  peer.unsubscribe?.();peer.unsubscribeAnswer?.();peer.unsubscribeOffer?.();
  peer.pc.close();peer.audio.remove();voicePeers.delete(key);
}
async function syncVoicePeers() {
  if(!localStream||!database)return;
  const nearby=Array.from(remotePlayers,([key,entry])=>[key,entry])
    .filter(([,entry])=>Math.hypot(playerData.x-(Number(entry.data.x)||0),playerData.z-(Number(entry.data.z)||0))<=voiceRange);
  const nearbyKeys=new Set(nearby.map(([key])=>key));
  for(const [key,peer]of voicePeers){
    if(!nearbyKeys.has(key)&&peer.audioSender.track)await peer.audioSender.replaceTrack(null);
    if(nearbyKeys.has(key)&&!voiceMuted&&!peer.audioSender.track)
      await peer.audioSender.replaceTrack(localStream.getAudioTracks()[0]||null);
  }
  for(const [key]of nearby)if(!voicePeers.has(key))await connectVoicePeer(key);
}
async function toggleVoice() {
  if(!localStream){
    try{
      if(!navigator.mediaDevices?.getUserMedia)throw new Error('Voice chat needs a secure browser context (HTTPS or localhost).');
      localStream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true},video:false});
      voiceMuted=false;showToast('Proximity voice is on. Wander closer to talk.');
      syncVoicePeers();
    }catch(error){showToast(error.message||'Microphone access was not allowed.');return;}
  }else{
    voiceMuted=!voiceMuted;localStream.getAudioTracks().forEach(track=>{track.enabled=!voiceMuted;});
    showToast(voiceMuted?'Voice muted.':'Voice unmuted.');
  }
  $('voiceButton').textContent=voiceMuted?'◉ Enable voice':'◉ Mute voice';
  $('voiceButton').setAttribute('aria-pressed',String(!voiceMuted));
  $('helpVoiceButton').textContent=voiceMuted?'Enable voice chat':'Mute voice chat';
  publishPosition();
}
async function publishMonsterState() {
  if(!database||worldOwnerKey!==playerKey)return;
  lastMonsterWrite=performance.now();
  try{
    await Promise.all(monsters.map(monster=>monstersRef.child(safeKey(monster.id)).update({
      x:monster.x,z:monster.z,lastSeen:Date.now()
    })));
  }catch(error){console.debug('[The Hollow] Monster state could not sync.',error);}
}
async function initializeMonsterState() {
  for(const monster of monsters){
    const ref=monstersRef.child(safeKey(monster.id));
    if(typeof ref.transaction==='function'){
      await ref.transaction(current=>{
        if(current&&Number(current.spawnX)===monster.homeX&&Number(current.spawnZ)===monster.homeZ)return current;
        const hp=current&&Number.isFinite(Number(current.hp))?Math.max(0,Number(current.hp)):monster.hp;
        return {...current,x:monster.homeX,z:monster.homeZ,spawnX:monster.homeX,spawnZ:monster.homeZ,
          hp,lastSeen:Date.now()};
      });
    }else{
      const snapshot=await ref.get(),current=snapshot.val();
      if(!current||Number(current.spawnX)!==monster.homeX||Number(current.spawnZ)!==monster.homeZ){
        const hp=current&&Number.isFinite(Number(current.hp))?Math.max(0,Number(current.hp)):monster.hp;
        await ref.set({...current,x:monster.homeX,z:monster.homeZ,spawnX:monster.homeX,spawnZ:monster.homeZ,
          hp,lastSeen:Date.now()});
      }
    }
  }
}
async function damageMonster(monster,damage) {
  if(!monstersRef)return;
  const ref=monstersRef.child(safeKey(monster.id));
  try{
    if(typeof ref.transaction==='function'){
      const result=await ref.transaction(current=>{
        if(!current)return;
        return {...current,hp:Math.max(0,(Number(current.hp)||0)-damage),lastSeen:Date.now()};
      });
      if(result.committed&&Number(result.snapshot.val()?.hp)===0)showToast('The '+monster.name.toLowerCase()+' scattered into the dark.');
      return;
    }
    const snapshot=await ref.get(),current=snapshot.val();
    if(!current)return;
    const hp=Math.max(0,(Number(current.hp)||0)-damage);
    await ref.update({hp,lastSeen:Date.now()});
    if(hp===0)showToast('The '+monster.name.toLowerCase()+' scattered into the dark.');
  }catch(error){console.error('[The Hollow] Could not damage the monster.',error);}
}
function bindInterface() {
  $('playerName').textContent=playerName;$('avatarMark').textContent=playerName.slice(0,1).toUpperCase();
  $('vrMovementMode').value=vrMovementMode;
  $('vrMovementMode').addEventListener('change',()=>{
    vrMovementMode=$('vrMovementMode').value==='arm-swing'?'arm-swing':'joystick';
    localStorage.setItem('hollowVRMovement',vrMovementMode);
    previousGtagHandPositions=[null,null];
    showToast(vrMovementMode==='arm-swing'?'Arm-swing movement selected.':'Joystick movement selected.');
  });
  $('sektorComputerClose').addEventListener('click',closeSektorComputer);
  $('sektorComputerFrame').addEventListener('load',connectSektorSpeakers);
  renderHealth();
  const roomName=String(params.get('name')||'').replace(/[<>]/g,'').trim().slice(0,32);
  $('roomLabel').textContent=(roomName?roomName+' · ':'Server ')+roomCode+' · Shared hangout';
  $('chatForm').addEventListener('submit',sendChat);
  $('chatInput').addEventListener('focus',()=>keys.clear());
  $('chatInput').addEventListener('keydown',event=>event.stopPropagation());
  $('clearChatButton').addEventListener('click',()=>{
    chatNearbyOnly=!chatNearbyOnly;$('clearChatButton').textContent=chatNearbyOnly?'NEARBY':'LOBBY';
    if(chatRef)chatRef.get().then(snapshot=>renderChatMessages(snapshot.val())).catch(error=>console.error('[The Hollow] Could not filter chat.',error));
  });
  $('voiceButton').addEventListener('click',toggleVoice);
  $('helpVoiceButton').addEventListener('click',toggleVoice);
  $('helpButton').addEventListener('click',()=>{$('helpDialog').hidden=false;});
  $('helpClose').addEventListener('click',()=>{$('helpDialog').hidden=true;});
  $('helpDialog').addEventListener('click',event=>{if(event.target===$('helpDialog'))$('helpDialog').hidden=true;});
  $('mapButton').addEventListener('click',openMap);
  $('mapClose').addEventListener('click',closeMap);
  $('mapDialog').addEventListener('click',event=>{if(event.target===$('mapDialog'))closeMap();});
  $('waveButton').addEventListener('click',waveToNearby);
  $('pickaxeButton').addEventListener('click',()=>setTool('pickaxe'));
  $('bombButton').addEventListener('click',()=>setTool('bomb'));
  $('mobilePickaxe').addEventListener('click',()=>useActiveTool());
  $('mobileInteract').addEventListener('click',exploreNearby);
  const sprintButton=$('mobileSprint');
  sprintButton.addEventListener('pointerdown',event=>{event.preventDefault();sprintButton.setPointerCapture(event.pointerId);keys.add('ShiftLeft');sprintButton.setAttribute('aria-pressed','true');});
  for(const name of ['pointerup','pointercancel','lostpointercapture'])sprintButton.addEventListener(name,()=>{keys.delete('ShiftLeft');sprintButton.setAttribute('aria-pressed','false');});
  document.querySelectorAll('[data-move]').forEach(button=>{
    const map={forward:'KeyW',back:'KeyS',left:'KeyA',right:'KeyD'};
    const key=map[button.dataset.move];
    button.addEventListener('pointerdown',event=>{event.preventDefault();button.setPointerCapture(event.pointerId);keys.add(key);});
    for(const name of ['pointerup','pointercancel','lostpointercapture'])button.addEventListener(name,()=>keys.delete(key));
  });
  document.addEventListener('keydown',event=>{
    if(['INPUT','TEXTAREA','SELECT'].includes(document.activeElement?.tagName))return;
    if(!$('mapDialog').hidden){if(event.code==='Escape')closeMap();return;}
    if(event.code==='KeyM'){openMap();event.preventDefault();return;}
    if(['KeyW','KeyA','KeyS','KeyD','ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(event.code)){event.preventDefault();keys.add(event.code);}
    else if(event.code==='ShiftLeft'||event.code==='ShiftRight'){keys.add(event.code);}
    else if(event.code==='KeyE')exploreNearby();
    else if(event.code==='KeyQ')waveToNearby();
    else if(event.code==='Digit1')setTool('pickaxe');
    else if(event.code==='Digit2')setTool('bomb');
    else if(event.code==='Enter'){$('chatInput').focus();event.preventDefault();}
    else if(event.code==='Escape'&&sektorComputerOpen)closeSektorComputer();
    else if(event.code==='Escape'&&pointerLocked)document.exitPointerLock();
  });
  document.addEventListener('keyup',event=>keys.delete(event.code));
  window.addEventListener('blur',()=>{keys.clear();sprintButton.setAttribute('aria-pressed','false');});
  $('worldCanvas').addEventListener('click',event=>{
    if(event.pointerType==='mouse'&&event.button===0&&!pointerLocked){
      $('worldCanvas').requestPointerLock?.();return;
    }
    useActiveTool();
  });
  document.addEventListener('pointerlockchange',()=>{pointerLocked=document.pointerLockElement===$('worldCanvas');});
  $('worldCanvas').addEventListener('pointerdown',event=>{
    if(event.pointerType!=='mouse'){dragging=true;lastPointerX=event.clientX;lastPointerY=event.clientY;}
  });
  $('worldCanvas').addEventListener('pointermove',event=>{
    if(pointerLocked){lookYaw-=event.movementX*.003;cameraPitch=THREE.MathUtils.clamp(cameraPitch-event.movementY*.002,-.1,.78);}
    else if(dragging){lookYaw-=(event.clientX-lastPointerX)*.006;cameraPitch=THREE.MathUtils.clamp(cameraPitch-(event.clientY-lastPointerY)*.005,-.1,.78);lastPointerX=event.clientX;lastPointerY=event.clientY;}
  });
  for(const name of ['pointerup','pointercancel','pointerleave'])$('worldCanvas').addEventListener(name,()=>dragging=false);
  $('worldCanvas').addEventListener('wheel',event=>{cameraDistance=THREE.MathUtils.clamp(cameraDistance+event.deltaY*.008,6,18);event.preventDefault();},{passive:false});
  renderInventory();
}
async function setupDatabase() {
  if(!lanMode&&!firebaseReady){
    throw new Error('Firebase is not available.');
  }
  let app;
  if(firebaseReady){
    app=firebaseApi.app();
  }else if(lanMode&&firebaseApi?.initializeApp){
    app=firebaseApi.initializeApp();
  }else{
    throw new Error('LAN database adapter is unavailable.');
  }
  const auth=app.auth?app.auth():firebaseApi.auth?.();
  if(!auth?.currentUser){
    if(!auth?.signInAnonymously)throw new Error('Anonymous database sign-in is unavailable.');
    await auth.signInAnonymously();
  }
  database=app.database();
  return openRoom();
}
async function openRoom() {
  playersRef=database.ref(roomRoot+'/players');playerRef=playersRef.child(playerKey);
  chatRef=database.ref(roomRoot+'/chat').limitToLast(60);worldRef=database.ref(roomRoot+'/world');
  playerRef.onDisconnect().remove().catch(error=>console.debug('[The Hollow] Presence cleanup unavailable.',error));
  publishPosition();
  playersRef.on('value',snapshot=>syncRemotePlayers(snapshot.val()||{}));
  chatRef.on('value',snapshot=>renderChatMessages(snapshot.val()||{}));
  monstersRef=worldRef.child('monsters');
  await initializeMonsterState();
  monstersRef.on('value',snapshot=>{
    const state=snapshot.val()||{};
    for(const monster of monsters){
      const value=state[safeKey(monster.id)];if(!value)continue;
      if(worldOwnerKey!==playerKey){
        monster.x=Number(value.x)||monster.x;monster.z=Number(value.z)||monster.z;
      }
      monster.hp=Math.max(0,Number(value.hp)||0);
      const model=monsterMeshes.get(monster.id);if(model)model.visible=monster.hp>0;
    }
  });
  worldRef.child('resources').on('value',snapshot=>{
    const state=snapshot.val()||{};
    for(const node of resources){
      const entry=state[node.id],mesh=targetResourceMeshes.get(node.id);
      if(mesh)mesh.visible=!(Number(entry?.availableAt)>Date.now());
    }
  });
  database.ref(roomRoot+'/blasts').limitToLast(10).on('child_added',snapshot=>{
    const event=snapshot.val();
    if(event&&event.byKey!==playerKey&&Date.now()-Number(event.createdAt)<10_000)detonate(event,false);
  });
  await publishMonsterState();
}
function start() {
  bindInterface();
  try{
    buildEnvironment();
    setTimeout(()=>$('loadingCover').classList.add('dismissed'),700);
    setupDatabase().catch(error=>{
      console.error('[The Hollow] Could not connect to the server room.',error);
      showToast('Shared room connection failed. You can still explore solo; refresh to retry.');
    });
  }catch(error){
    console.error('[The Hollow] Could not build the 3D hangout.',error);
    $('loadingCover').querySelector('strong').textContent='This browser cannot open the 3D world';
    $('loadingCover').querySelector('span').textContent='Try a recent browser with WebGL enabled.';
  }
}
window.addEventListener('pagehide',()=>{
  destroyed=true;
  renderer?.setAnimationLoop(null);
  if(playerRef)playerRef.remove().catch(()=>{});
  for(const key of voicePeers.keys())closeVoicePeer(key);
  localStream?.getTracks().forEach(track=>track.stop());
  sektorAudioListener?.context.close().catch(error=>console.debug('[The Hollow] Speaker audio cleanup failed.',error));
});
start();

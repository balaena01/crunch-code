import { api } from '../api.js';
import { t } from '../i18n.js';
import { FolderBrowser } from '../newsession.js';

const label = (key, values) => t('ult.music'+key,values);
const time = seconds => Math.floor(seconds/60)+':'+String(Math.floor(seconds%60)).padStart(2,'0');
const leaf = path => path.split(/[\\/]/).filter(Boolean).pop() || path;
const pageSize = 80;

// With a server from before the music route, play directly from the local
// file picker. The files never leave the browser. Only the active track has a URL.
function localLibrary(files) {
  const tracks=[];
  let folder='';
  for (const file of files) {
    const match=/^(.+)\.(mp3|m4a|aac|flac|wav|ogg|oga|opus|aiff?|weba)$/i.exec(file.name);
    const parts=(file.webkitRelativePath||file.name).split('/').slice(0,-1);
    if (!folder) folder=parts[0]||'';
    if (!match || parts.some(s=>s.startsWith('.')) || file.name.startsWith('.')) continue;
    tracks.push({id:file,title:match[1],ext:match[2],dir:parts.slice(1).join('/'),file});
  }
  const order=new Intl.Collator(undefined,{numeric:true,sensitivity:'base'});
  tracks.sort((a,b)=>order.compare(a.dir,b.dir)||order.compare(a.title,b.title));
  return {folder:folder||label(''),tracks};
}

export function createMusic({ui, sfx, icon, recordKey, signal}) {
  const root=document.createElement('section');
  root.className='ult-player';
  root.hidden=true;
  root.setAttribute('aria-label',label('Title'));
  const key=(id,text,pic,show=false)=>'<button type="button" class="ult-key" data-record="'+id+
    '" aria-label="'+label(text)+'" title="'+label(text)+'">'+(pic?icon(pic):'')+
    (show?'<span>'+label(text)+'</span>':'')+'</button>';
  root.innerHTML=
    '<header>'+icon('music')+'<h2>'+label('Title')+'</h2><span class="record-count"></span></header>'+
    '<div class="record-library">'+key('folder','Folder','folder',true)+
      key('refresh','Refresh','refresh')+key('eject','Clear','eject')+
      '<input type="file" multiple webkitdirectory hidden></div>'+
    '<div class="record-notice" role="status" hidden></div>'+
    '<div class="record-tracks"></div>'+
    '<div class="record-dialog" hidden></div>'+
    '<div class="record-now" hidden><small></small><strong></strong>'+
      '<div class="record-line"><time>0:00</time>'+
        '<input type="range" min="0" max="1000" value="0" aria-label="'+label('Seek')+'"><time>0:00</time></div></div>'+
    '<div class="record-controls">'+key('cancel','Cancel','back',true)+key('prev','Prev','skipBack')+
      key('play','Play','play')+key('next','Next','skip')+
      '<label>'+icon('sound')+'<input type="range" min="0" max="100" value="65" aria-label="'+label('Volume')+'"></label>'+
      key('unmute','Unmute','muted',true)+'</div>';
  const audio=document.createElement('audio');
  audio.preload='metadata';
  root.append(audio);
  ui.append(root);
  const $=sel=>root.querySelector(sel);
  const get=id=>$('[data-record="'+id+'"]');
  const controls=$('.record-controls'), library=$('.record-library'), dialog=$('.record-dialog');
  const file=$('input[type=file]'), tracks=$('.record-tracks'), notice=$('.record-notice');
  const now=$('.record-now'), seek=$('.record-line input'), volume=$('label input');
  const [elapsed,duration]=now.querySelectorAll('time');
  const play=get('play'), folder=get('folder');
  let album={folder:'',tracks:[]}, at=0, loaded=false, local=false, busy=false, first=0;
  let blob='', source=null, error='', failed=false, attempt=0;

  function syncVolume() {
    volume.style.setProperty('--fill',volume.value+'%');
    audio.muted=sfx.muted || !sfx.volume || !Number(volume.value);
    const level=sfx.volume*Number(volume.value)/100;
    try { audio.volume=level; } catch { /* Some phones only support system volume. */ }
    controls.querySelector('label').hidden=sfx.muted || Math.abs(audio.volume-level)>.001;
    get('unmute').hidden=!sfx.muted;
    info();
  }
  function info() {
    const why=busy?'Scan':error || (album.offline?'Denied':album.partial?'Partial':
      !sfx.volume?'Muted':local?'Local':'');
    const str=why?label(why):'';
    if (str!==notice.textContent) notice.textContent=str;
    notice.hidden=!str || !dialog.hidden;
    notice.toggleAttribute('data-error',!!error || !!album.offline);
  }
  function timeline() {
    if (root.hidden) return;
    const end=Number.isFinite(audio.duration) && source ? audio.duration : 0;
    const t=end ? audio.currentTime : 0;
    seek.disabled=!end;
    seek.value=String(end?Math.round(t/end*1000):0);
    seek.style.setProperty('--fill',seek.value/10+'%');
    seek.setAttribute('aria-valuetext',time(t));
    elapsed.textContent=time(t);
    duration.textContent=end?time(end):'–:––';
  }
  function paint() {
    const track=album.tracks[at], on=player.playing;
    const action=label(on?'Pause':'Play');
    if (play.title!==action) {
      play.title=action;
      play.setAttribute('aria-label',action);
      play.innerHTML=icon(on?'pause':'play');
    }
    recordKey.toggleAttribute('data-playing',on);
    recordKey.title=on?label('')+' · '+track.title:label('');
    root.toggleAttribute('data-playing',on);
    root.toggleAttribute('data-empty',!track);
    play.disabled=!track;
    get('prev').disabled=get('next').disabled=album.tracks.length<2;
    if (track) {
      now.querySelector('strong').textContent=track.title;
      now.querySelector('small').textContent=[leaf(album.folder),track.dir,track.ext.toUpperCase()].filter(Boolean).join('  /  ');
    }
    now.hidden=!track || !dialog.hidden;
    tracks.querySelector('[aria-current]')?.removeAttribute('aria-current');
    tracks.querySelector('[data-track="'+at+'"]')?.setAttribute('aria-current','true');
    info();
    timeline();
  }
  function showPage(index) {
    first=Math.floor(index/pageSize)*pageSize;
    const fragment=document.createDocumentFragment();
    const end=Math.min(album.tracks.length,first+pageSize);
    tracks.replaceChildren();
    if (first>0) tracks.insertAdjacentHTML('afterbegin',key('earlier','Earlier','previous',true));
    for (let i=first;i<end;i++) {
      const song=album.tracks[i];
      const row=document.createElement('button');
      row.type='button';
      row.dataset.track=i;
      row.innerHTML='<i></i><span><strong></strong><small></small></span><b></b>';
      row.querySelector('i').textContent=String(i+1).padStart(2,'0');
      row.querySelector('strong').textContent=song.title;
      row.querySelector('small').textContent=song.dir;
      row.querySelector('b').textContent=song.ext.toUpperCase();
      row.title=[song.dir,song.title].filter(Boolean).join('/');
      fragment.append(row);
    }
    tracks.append(fragment);
    if (end<album.tracks.length) tracks.insertAdjacentHTML('beforeend',key('more','More','next',true));
    tracks.scrollTop=0;
    tracks.querySelector('[data-track="'+at+'"]')?.setAttribute('aria-current','true');
  }
  function drawLibrary() {
    const n=album.tracks.length;
    folder.querySelector('span').textContent=album.folder?leaf(album.folder):label('Folder');
    folder.title=album.folder||label('Folder');
    folder.disabled=busy;
    get('refresh').hidden=local || (!album.folder && !failed);
    get('refresh').disabled=busy;
    get('eject').hidden=!album.folder;
    get('eject').disabled=busy;
    $('.record-count').textContent=n?label('Count',{n}):'';
    tracks.replaceChildren();
    if (n) {
      showPage(at);
      tracks.querySelector('[aria-current]')?.scrollIntoView({block:'nearest'});
    } else if (!busy && !failed && !album.offline) {
      tracks.innerHTML='<div class="record-empty">'+icon('music')+'<p>'+
        label(album.folder?'None':local?'Folder':'Help')+'</p></div>';
    }
    paint();
  }
  function showDialog(content) {
    const open=!!content;
    dialog.replaceChildren(...(open?[content]:[]));
    dialog.hidden=!open;
    library.hidden=tracks.hidden=open;
    root.toggleAttribute('data-picking',open);
    get('cancel').hidden=!open;
    paint();
  }
  function release() {
    ++attempt;
    source=null;
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    if (blob) URL.revokeObjectURL(blob);
    blob='';
  }
  function install(data) {
    const index=data.tracks.findIndex(song=>song.id===album.tracks[at]?.id);
    if (index<0 && source) release();
    at=Math.max(index,0);
    album=data;
    error='';
    failed=false;
  }
  async function request(method='GET',body) {
    if (busy) return;
    busy=true;
    showDialog(null);
    error='';
    info();
    for (const button of library.querySelectorAll('button')) button.disabled=true;
    try {
      const data=await api(method,'/api/music',body,{signal,timeout:60000});
      if (signal.aborted) return;
      if (!Array.isArray(data?.tracks)) throw new Error('No library returned');
      install(data);
      loaded=true;
    } catch (e) {
      if (signal.aborted) return;
      if (method==='GET' && (e.status===404 || e.status===405)) {
        local=loaded=true;
      } else {
        failed=true;
        error=e.status===400?'Denied':'LoadError';
      }
    } finally {
      busy=false;
      if (!signal.aborted) drawLibrary();
    }
  }
  function browse() {
    if (local) return file.click();
    const box=document.createElement('div');
    const hint=document.createElement('p');
    hint.textContent=label('Scope');
    const browser=new FolderBrowser({
      start:album.offline?'':album.folder,
      onChoose:path=>request('POST',{folder:path}),
    });
    box.append(hint,browser.root);
    showDialog(box);
  }
  function confirmEject() {
    const box=document.createElement('div');
    box.innerHTML='<p>'+label('ClearConfirm')+'</p>'+key('forget','Yes','eject',true);
    showDialog(box);
  }
  function select(index) {
    const song=album.tracks[index];
    if (!song) return;
    error='';
    if (source!==song.id || audio.error) {
      if (source) release();
      source=song.id;
      audio.src=song.file?(blob=URL.createObjectURL(song.file)):'/api/music/track/'+song.id;
    } else if (audio.ended) audio.currentTime=0;
    at=index;
    const seq=++attempt;
    sfx.tavern?.('needle');
    audio.play().catch(e=>{
      if (seq!==attempt || signal.aborted || e.name==='AbortError') return;
      error=e.name==='NotAllowedError'?'Blocked':'Failed';
      paint();
    });
    if (at<first || at>=first+pageSize) showPage(at);
    paint();
    if (!root.hidden) tracks.querySelector('[aria-current]')?.scrollIntoView({block:'nearest'});
  }
  function toggle() {
    if (!dialog.hidden) return;
    if (busy && !album.tracks.length) return;
    if (!album.tracks.length) return browse();
    if (audio.paused || audio.ended || audio.error) select(at);
    else {
      sfx.tavern?.('lift');
      audio.pause();
    }
  }
  function back() {
    if (dialog.hidden) return false;
    showDialog(null);
    return true;
  }
  const player={
    controls,back,toggle,syncVolume,
    get playing() { return !!source && !audio.paused && !audio.ended && !audio.error; },
    get progress() { return source && audio.duration>0?Math.min(1,audio.currentTime/audio.duration):0; },
    show(open) {
      root.hidden=!open;
      if (!open) return back();
      if (!loaded) request();
      else {
        paint();
        tracks.querySelector('[aria-current]')?.scrollIntoView({block:'nearest'});
      }
    }
  };
  root.addEventListener('click',e=>{
    const target=e.target.closest('button');
    if (!target || target.disabled) return;
    const {record,track}=target.dataset;
    if (track!==undefined) {
      if (Number(track)===at && player.playing) toggle();
      else select(Number(track));
    } else if (record==='folder') browse();
    else if (record==='cancel') back();
    else if (record==='eject') confirmEject();
    else if (record==='forget') {
      if (!local) return request('DELETE');
      install({folder:'',tracks:[]});
      showDialog(null);
      drawLibrary();
    } else if (record==='refresh') request(album.folder?'POST':'GET',album.folder?{refresh:true}:undefined);
    else if (record==='play') toggle();
    else if (record==='earlier' || record==='more') {
      const page=record==='earlier'?first-pageSize:first+pageSize;
      if (page>=0 && page<album.tracks.length) {
        showPage(page);
        tracks.querySelector('[data-track]')?.focus({preventScroll:true});
      }
    }
    else if (record==='prev' || record==='next') {
      const n=album.tracks.length;
      select((at+(record==='next'?1:-1)+n)%n);
    } else if (record==='unmute') document.getElementById('btn-sound').click();
  });
  file.addEventListener('change',()=>{
    if (!file.files.length) return;
    install(localLibrary(file.files));
    file.value='';
    drawLibrary();
  });
  volume.addEventListener('input',syncVolume);
  seek.addEventListener('input',()=>{
    if (Number.isFinite(audio.duration)) audio.currentTime=audio.duration*Number(seek.value)/1000;
    timeline();
  });
  for (const type of ['loadedmetadata','timeupdate','durationchange']) audio.addEventListener(type,timeline,{signal});
  for (const type of ['play','pause','playing']) audio.addEventListener(type,paint,{signal});
  audio.addEventListener('error',()=>{
    if (source && audio.error) { error='Failed'; paint(); }
  },{signal});
  audio.addEventListener('ended',()=>{
    if (at+1<album.tracks.length) select(at+1);
    else paint();
  },{signal});
  signal.addEventListener('abort',()=>{
    release();
    if (sfx.recordPlayer===player) sfx.recordPlayer=null;
  },{once:true});
  sfx.recordPlayer=player;
  syncVolume();
  showDialog(null);
  drawLibrary();
  return player;
}

// PRD 회의실이 보낸 회의 기록과 PRD를 내 Drive의 'PRD 회의실' 폴더에 저장한다.
// `npm run drive-setup`이 비밀값을 채운 사본을 data/drive-script.gs에 만든다. 이 파일에는 적지 않는다.
const SECRET = '__SECRET__';

// 폴더 안에서 휴지통에 없는 파일을 이름으로 찾는다
function read(folder, name) {
  const files = folder.getFilesByName(name);
  while (files.hasNext()) {
    const file = files.next();
    if (!file.isTrashed()) return file;
  }
  return null;
}

function doPost(e) {
  const reply = data => ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
  const request = JSON.parse(e.postData.contents);
  if (request.secret !== SECRET) return reply({ error: '비밀값이 다릅니다' });

  // 지웠거나 휴지통에 넣은 것은 없는 것으로 보고 새로 만든다
  const alive = (get, id) => {
    try {
      const found = id && get(id);
      return found && !found.isTrashed() ? found : null;
    } catch (err) {
      return null;
    }
  };
  const props = PropertiesService.getScriptProperties();
  let folder = alive(id => DriveApp.getFolderById(id), props.getProperty('folder'));
  if (!folder) {
    folder = DriveApp.createFolder('PRD 회의실');
    props.setProperty('folder', folder.getId());
  }

  // 불러오기: 올려 둔 회의 목록
  if (request.action === 'list') {
    const rooms = [];
    const children = folder.getFolders();
    while (children.hasNext()) {
      const child = children.next();
      if (!child.isTrashed() && read(child, '회의 데이터.json')) {
        rooms.push({ folder: child.getId(), title: child.getName(), updated: read(child, '회의 데이터.json').getLastUpdated() });
      }
    }
    return reply({ rooms });
  }
  if (request.action === 'load') {
    const found = alive(id => DriveApp.getFolderById(id), request.folder);
    const data = found && read(found, '회의 데이터.json');
    if (!data) return reply({ error: 'Drive에서 그 회의를 찾을 수 없습니다' });
    const prd = read(found, 'PRD.md');
    const text = file => file.getBlob().getDataAsString();
    return reply({
      data: text(data), prd: prd ? text(prd) : '',
      ids: { folder: found.getId(), data: data.getId(), prd: prd && prd.getId(), record: read(found, '회의 기록.md') && read(found, '회의 기록.md').getId() },
    });
  }

  // 회의마다 하위 폴더 하나
  const room = alive(id => DriveApp.getFolderById(id), request.folder) || folder.createFolder(request.title);
  const ids = { folder: room.getId() };
  request.files.forEach(f => {
    const found = alive(id => DriveApp.getFileById(id), f.id);
    const file = found ? found.setContent(f.text) : room.createFile(f.name, f.text, 'text/markdown');
    ids[f.key] = file.getId();
  });
  return reply({ ids });
}

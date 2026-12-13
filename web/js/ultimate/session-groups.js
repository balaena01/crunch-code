// The board and the log use the same order. A deleted group must never
// make its sessions unreachable while the hub is receiving updates.
import { t } from '../i18n.js';

export function sections(hub) {
  const groups=new Map(hub.groupList().map(g=>[g.id,{id:g.id,name:g.name,members:[]}]));
  const other={id:'',name:t('grp.sw.ungrouped'),members:[]};
  for (const s of hub.open()) (groups.get(s.group) || other).members.push(s);
  if (other.members.length || !groups.size) groups.set('',other);
  return groups;
}

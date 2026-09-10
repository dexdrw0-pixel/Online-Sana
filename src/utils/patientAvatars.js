const AVATAR_COLORS = [
  { bg: '#4CD964', text: '#ffffff' },
  { bg: '#E8604C', text: '#ffffff' },
  { bg: '#F0A93B', text: '#1C1C1E' },
  { bg: '#3b82f6', text: '#ffffff' },
  { bg: '#8b5cf6', text: '#ffffff' },
  { bg: '#ec4899', text: '#ffffff' },
  { bg: '#14b8a6', text: '#ffffff' },
  { bg: '#f97316', text: '#ffffff' },
  { bg: '#06b6d4', text: '#ffffff' },
  { bg: '#84cc16', text: '#1C1C1E' },
];

function hashString(str) {
  let hash = 0;
  for (let i = 0; i < (str || '').length; i++) {
    hash = str.charCodeAt(i) + ((hash << 5) - hash);
  }
  return Math.abs(hash);
}

export function getPatientAvatar(name) {
  const color = AVATAR_COLORS[hashString(name || '') % AVATAR_COLORS.length];
  const initials = (name || '?')
    .split(' ')
    .map(n => n[0])
    .join('')
    .toUpperCase()
    .slice(0, 2);
  return { ...color, initials };
}

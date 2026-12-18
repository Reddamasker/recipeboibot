// Local store marks from the family setup screen, for offline presentation.
const listBy=(n,fn)=>Array.from({length:n},(_,i)=>fn(i)).join('');
function setupShopMark(i) {
  // Local monochrome signs also work when the offline preview has no network.
  const petal = '<path fill="none" stroke="currentColor" stroke-width="4.3" d="M24 19 18.5 13.5A7.8 7.8 0 1 1 29.5 13.5Z"/>';
  const label = (name,size,y=32) => `<text x="24" y="${y}" fill="white" text-anchor="middle" font-family="Inter,Arial,sans-serif" font-size="${size}" font-weight="900" letter-spacing="-1">${name}</text>`;
  const square = '<rect x="3" y="3" width="42" height="42" rx="8"/>';
  const circle = '<circle cx="24" cy="24" r="22"/>';
  const marks = [
    '<circle cx="23" cy="26" r="19.7"/><path d="M34 14H17.2l-3.4 14.2C19 25 27 24.7 27 30c0 3-2.4 4.7-5.8 4.7-2.8 0-5.3-1.1-7.5-3.2l-3.2 4.7c2.6 2.7 6.6 4.2 10.6 4.2 7.2 0 12.2-4.1 12.2-10.8 0-5.6-4.5-9.3-11.9-8l.6-2.5h10.2Z" fill="white"/><path d="M22 12C25 3 35 1 46 2c-4 9-11 13-24 10Z" stroke="white" stroke-width="2.4"/>',
    [0,90,180,270].map(angle=>`<g transform="rotate(${angle} 24 24)">${petal}</g>`).join(''),
    '<path d="M5 31V16Q5 6 15 6H42M43 17v15q0 10-10 10H6M15 31V17h3l6 8 6-8h3v14" fill="none" stroke="currentColor" stroke-width="5"/>',
    circle+label('Д',29,33),
    '<path d="M3 17q8 6 15 4C20 8 32 6 39 15l8 3-7 4C37 40 23 43 12 33L3 32l7-5z"/><circle cx="32" cy="16" r="3" fill="white"/><path d="M12 20q4 13 14 8l-3-7" fill="white"/>',
    '<rect x="1" y="14" width="46" height="20" rx="10"/><g fill="white"><circle cx="10" cy="24" r="5.3"/><circle cx="24" cy="24" r="5.3"/><circle cx="38" cy="24" r="5.3"/></g>',
    listBy(12,j=>`<ellipse cx="24" cy="9" rx="3.3" ry="7" transform="rotate(${30*j} 24 24)"/>`)+'<circle cx="24" cy="24" r="9" fill="white"/><circle cx="24" cy="24" r="7"/>',
    '<path d="m2 32 21-9 12-14 3 7 9-2-6 7c-5 14-13 18-21 17l-12 5 9-10Z"/><circle cx="35" cy="19" r="2" fill="white"/><path d="m7 29 24-18-8 12Z" opacity=".6"/>',
    '<rect x="0" y="9" width="48" height="30" rx="3"/>'+label('METRO',12,28),
    '<path d="M2 9h8l8 22 5-15h7L20 40h-6ZM22 9h8l6 17 6-17h6L37 40h-5Z"/>',
    square+label('АВ',22,31),
    '<path d="M12 43c9-8 24-20 24-31 0-11-17-8-22 4-5 13 6 18 23 22M8 32l29-15" stroke="currentColor" fill="none" stroke-width="6" stroke-linecap="round"/>',
    circle+'<path d="M32 17a11 11 0 1 0 0 14M26 24h15M37 18h8" stroke="white" stroke-width="5" fill="none" stroke-linecap="round"/>'
  ];
  return `<span class="fm-mark"><svg viewBox="0 0 48 48" fill="currentColor" aria-hidden="true">${marks[i]}</svg></span>`;
}

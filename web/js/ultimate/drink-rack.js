// Distances are in room coordinates. Leave the back strip free for impacts,
// and the left rear corner for the printer and the card stand.
export const surface=.86;

export function counterPlaces(columns,portrait,log,aspect) {
  const size=log?.06:portrait?.063:.078;
  const pitch=size*.95;
  const front=portrait?.918:log?.83:aspect>1.48?.862:.912;
  const right=log?.009:portrait?.098:.105;
  const places=[];
  function seat(x,z,row) {
    places.push({x,y:surface,z,size,row,half:size*.47});
  }
  // Interleave the rows from the first round. The narrower back row
  // wraps around the ticket feed rather than crossing the machine.
  const across=!portrait && !log && aspect>1.23 ? columns+1 : columns;
  const rear=columns*3-2*across;
  for (let i=0;i<across;i++) {
    seat(right-i*pitch,front,0);
    if (i<rear) {
      const n=portrait?rear:Math.ceil(rear/2);
      const col=i%n;
      if (portrait) seat(-.134+col*pitch,.481,2);
      else if (log) seat((i<n?-.148:-.052)+col*pitch,i<n?.621:.493,2);
      // Leave the sightline to the impact clear when RUSH refills place 1.
      else if (i<n) seat(-.18+col*.098,.67,2);
      else seat(-.13+col*(rear-n===3?.13:.087),.577,2);
    }
    seat(right+(log?.031:-.03)-i*pitch,portrait?.752:.743,1);
  }
  return places;
}

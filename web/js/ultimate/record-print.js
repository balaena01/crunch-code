import { words } from './game-parts.js';

const tau=Math.PI*2;

// A single atlas for the grooves and printed paper. The two specular fans
// are evaluated in world space, independently of this rotating artwork.
export const recordPrint={
  w:500,h:500,
  draw(c) {
    c.translate(250,250);
    const arc=(r,ink,width=1,start=0,end=tau)=>{
      c.beginPath();
      c.arc(0,0,r,start,end);
      c.strokeStyle=ink;
      c.lineWidth=width;
      c.stroke();
    };
    c.fillStyle='#0a0d14';
    c.fillRect(-250,-250,500,500);
    for (let i=94;i<249;i+=2) {
      arc(i,(i%7)<2?'#252932':'#1f2029',.85+.32*Math.sin(i*1.27));
    }
    for (const r of [95,135,179,218,246]) {
      arc(r,'#06070c',3);
      arc(r-1.7,'#343540',.82);
    }
    for (let i=0;i<27;i++) {
      const a=i*2.39;
      arc(96+i*71%147,'#aca18d44',.62,a,a+.034+.015*(i%5));
    }
    arc(249,'#887f75',1.3);
    arc(88,'#62432e',1.6);
    const paper=c.createRadialGradient(-22,-34,0,0,0,89);
    paper.addColorStop(0,'#f4c78c');
    paper.addColorStop(.89,'#d78749');
    paper.addColorStop(1,'#782b1b');
    arc(41.7,paper,83.4);
    c.save();
    c.beginPath();
    c.arc(0,0,78,0,tau);
    c.clip();
    c.fillStyle='#99391d';
    c.fillRect(-80,-80,160,67);
    c.fillStyle='#103338';
    c.fillRect(-80,-15,160,33);
    for (let i=0;i<6;i++) {
      c.beginPath();
      c.moveTo(-60,-28-i*5);
      c.bezierCurveTo(-9,1-i*6,7,-55-i*6,60,-26-i*5);
      c.strokeStyle='#ffdda2';
      c.lineWidth=2.25;
      c.stroke();
    }
    c.restore();
    arc(77,'#ffcd7b',2.8);
    arc(73,'#252829',1.45);
    arc(67,'#ebad64',1.5,-2.53,-.64);
    arc(65,'#704129',1.5,.53,2.61);
    arc(60,'#704129',.95,.67,2.47);
    arc(15,'#d1a160',2.1);
    for (let i=0;i<30;i++) {
      const a=i*tau/30;
      arc(81,'#451a17',1.8,a,a+.045);
    }
    words(c,'A',-49,0,20);
    words(c,'33⅓',46,0,14);
    words(c,'01',0,38,25,'#53241a');
    for (const x of [-41,41]) for (let i=0;i<3;i++) {
      c.fillStyle='#613a27';
      c.fillRect(x-10+i*2,30+i*5,20-i*4,1.6);
    }
    // Deterministic dust and fibres, sparse enough to survive the mip chain.
    for (let i=0;i<1400;i++) {
      const a=i*2.397, r=(i*97.37)%247;
      c.fillStyle=r<83?'#31140e44':'#eed9b43d';
      c.fillRect(r*Math.cos(a),r*Math.sin(a),i%8===0?1.9:.85,.8);
    }
  }
};

// Backlit moving-coil scale. The pivot is 14% above the lower edge.
export const meterPrint={
  w:192,h:68,
  draw(c,w,h) {
    const paper=c.createRadialGradient(96,45,1,96,45,108);
    paper.addColorStop(0,'#ffebae');
    paper.addColorStop(.67,'#e6af69');
    paper.addColorStop(1,'#80441c');
    c.fillStyle=paper;
    c.fillRect(0,0,w,h);
    c.translate(96,59);
    for (let i=0;i<=24;i++) {
      const a=(i-12)*.088;
      c.save();
      c.rotate(a);
      c.fillStyle=i>18?'#be2b16':'#351f15';
      c.fillRect(-1,-49,2,i%3?5:11);
      c.restore();
    }
    for (const [a,b,ink] of [[-1.06,.53,'#462112'],[.53,1.06,'#c22311']]) {
      c.beginPath();
      c.arc(0,0,37,a-tau/4,b-tau/4);
      c.strokeStyle=ink;
      c.lineWidth=2.4;
      c.stroke();
    }
    words(c,'−',-64,-22,22,'#4e3017');
    words(c,'+',64,-22,19,'#9c1d11');
    c.fillStyle='#ffeeca66';
    c.fillRect(-96,-59,192,8);
  }
};

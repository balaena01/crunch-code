// Bake surface normals, depth and ambient occlusion for flat, hand-drawn cels.
// Input coordinates refer to the 1536 x 1024 pose sheet, measured from the
// top left. Each output texel covers four pixels in each direction. The
// texture carries lighting data only. The colour and alpha stay in the art.
#include <algorithm>
#include <cmath>
#include <fstream>
#include <iostream>
#include <vector>

namespace {
constexpr int width = 768, height = 512;
constexpr double pi = 3.141592653589793;
std::vector<double> z(width*height);

double sample(int x, int y) {
    if (x < 0 || y < 0 || x >= width || y >= height) return 0;
    return z[y*width+x];
}

// Smooth the transition where two volumes of a sleeve or coat meet.
void add(int x, int y, double d) {
    auto& old = z[y*width+x];
    const double blend = std::max(0., 1-std::abs(old-d)/14.);
    old = std::max(old,d) + 3.5*blend*blend;
}

void oval(double cx, double cy, double rx, double ry, double base, double rise) {
    for (int j=0;j<height;++j) {
        const double v = (2*j+1-cy)/ry;
        if (std::abs(v) >= 1) continue;
        for (int i=0;i<width;++i) {
            const double u = (2*i+1-cx)/rx;
            const double r = 1-u*u-v*v;
            if (r > 0) add(i,j,base+rise*std::sqrt(r));
        }
    }
}

// A tapered limb with a rounded cross-section, including its distance
// towards the viewer. The outstretched hand can be in front of the torso.
struct Joint { double x,y,r,depth; };
void limb(Joint a, Joint b, double curve = 1) {
    const double dx = b.x-a.x, dy = b.y-a.y;
    const double len2 = dx*dx+dy*dy;
    const double pad = std::max(a.r,b.r);
    for (int j=0;j<height;++j) {
        const double y = 2*j+1;
        if (y < std::min(a.y,b.y)-pad || y > std::max(a.y,b.y)+pad) continue;
        for (int i=0;i<width;++i) {
            const double x = 2*i+1;
            const double t = std::clamp(((x-a.x)*dx+(y-a.y)*dy)/len2,0.,1.);
            const double u = x-a.x-t*dx, v = y-a.y-t*dy;
            const double radius = a.r+t*(b.r-a.r);
            const double r = radius*radius-u*u-v*v;
            if (r > 0) add(i,j,a.depth+t*(b.depth-a.depth)+curve*std::sqrt(r));
        }
    }
}

void sculpt() {
    for (int pose=0;pose<3;++pose) {
        const double x = pose == 0 ? 269 : pose == 1 ? 790 : 1251;
        const bool pickup = pose == 1;
        // Legs and boots. The bar hides most of them in the default shot.
        for (int s : {-1,1}) {
            limb({x+s*48,607,43,0},{x+s*33,736,31,3});
            limb({x+s*33,736,31,3},{x+s*38,879,30,0});
            limb({x+s*38,883,38,6},{x+s*43,980,43,16});
        }
        limb({x,333,104,0},{x,552,132,0},.85);
        // The flared hem, raised front placket and collar.
        oval(x,571,153,84,5,93);
        limb({x+9,326,29,82},{x+13,551,28,104},.49);
        for (int s : {-1,1}) {
            oval(x+s*55,286,57,45,55,47);
            if (pickup && s < 0) {
                limb({711,315,48,10},{655,393,51,69});
                limb({655,393,51,69},{585,422,62,108});
                limb({555,413,25,150},{521,430,23,178});
                limb({513,456,25,182},{493,495,25,189},.12);
            } else if (pose == 2) {
                limb({x+s*80,319,49,13},{x+s*88,377,55,86});
                oval(x+s*85,411,57,73,117,56);
                limb({x+s*81,407,23,168},{x+s*85,439,20,194});
            } else {
                const double d = pickup ? 13 : 0;
                limb({x+s*75+d,311,49,15},{x+s*122+d,478,54,38});
                limb({x+s*122+d,478,54,38},{x+s*136+d,565,48,54});
                limb({x+s*136+d,581,22,57},{x+s*127+d,625,22,55});
            }
        }
        if (pose == 2) {
            // The report faces the viewer just behind the fingers.
            for (int j=203;j<=253;++j) for (int i=581;i<=675;++i)
                add(i,j,182.+(227-j)*.18);
            oval(1257,454,24,23,187,7);
        }
        const double head = x-(pickup ? 29 : 0);
        oval(head,140,136,113,9,99);
        oval(head+4,90,107,47,12,69);
        oval(head+8,37,57,36,18,37);
        oval(head-(pickup ? 11 : 0),pickup ? 197 : 175,65,61,72,49);
        // Hair in front of each cheek and a fringe over the forehead.
        for (int s : {-1,1})
            oval(head+s*80,146,40,85,47,56);
        oval(head-10,119,40,65,81,48);
        const double scarf = x-(pickup ? 2 : 0);
        oval(scarf,242,100,51,54,76);
        oval(scarf-1,266,109,26,64,54);
        limb({scarf-9,290,31,104},{scarf-15,350,32,96},.52);
    }
}

struct Texel { double nx,ny,depth,ao; };
Texel lighting(int i,int j) {
    const double d = sample(i,j);
    if (d < 1) return {0,0,0,1};
    // Central differences over eight source pixels. +Y points up in the room.
    const double x = sample(i-2,j)-sample(i+2,j);
    const double y = sample(i,j+2)-sample(i,j-2);
    const double inv = 1/std::sqrt(64+x*x+y*y);
    double shadow = 0;
    // Integrate the visible horizon near the fringe, scarf, cuffs and hands.
    for (int k=0;k<10;++k) {
        const double u = std::cos(k*pi/5), v = std::sin(k*pi/5);
        double highest = 0;
        for (int r : {3,7,15,30,50}) {
            const double h = sample(i+int(std::lround(u*r)),j-int(std::lround(v*r)))-d;
            if (h <= 0) continue;
            const double cosine = ((x*u+y*v)*2*r+8*h)*inv/std::sqrt(4*r*r+h*h);
            highest = std::max(highest,cosine*(1-r*.009));
        }
        shadow += highest;
    }
    return {x*inv,y*inv,d/255.,std::clamp(1-shadow*.145,.52,1.)};
}
} // namespace

int main(int argc, char** argv) {
    if (argc != 2) return 1;
    sculpt();
    std::ofstream out(argv[1],std::ios::binary);
    if (!out) return 2;
    int filled = 0;
    // WebGL textures have their first row at the bottom.
    for (int j=height-2;j>=0;j-=2) for (int i=0;i<width;i+=2) {
        Texel sum{};
        for (int y=0;y<2;++y) for (int x=0;x<2;++x) {
            auto a = lighting(i+x,j+y);
            sum.nx += a.nx;
            sum.ny += a.ny;
            sum.depth += a.depth;
            sum.ao += a.ao;
        }
        if (sum.depth > 0) ++filled;
        for (double c : {.5+sum.nx*.125,.5+sum.ny*.125,sum.depth*.25,sum.ao*.25})
            out.put(char(std::lround(std::clamp(c,0.,1.)*255)));
    }
    out.close();
    std::cout << filled << " lit texels, 384 x 256 RGBA8\n";
    return !out || !filled ? 3 : 0;
}

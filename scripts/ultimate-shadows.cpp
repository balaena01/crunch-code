// Offline soft shadows and contact occlusion for the static tavern geometry.
// Input is the little-endian mesh and chart stream from ultimate-lightmap.mjs.
// Output is RGB, square-root encoded (0..4 linear radiance), in a PPM file.
#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <fstream>
#include <iostream>
#include <thread>
#include <vector>

namespace {
constexpr float pi=3.14159265f;
struct V {
    float x=0,y=0,z=0;
    V operator+(V a) const {return {x+a.x,y+a.y,z+a.z};}
    V operator-(V a) const {return {x-a.x,y-a.y,z-a.z};}
    V operator*(float s) const {return {x*s,y*s,z*s};}
    float dot(V a) const {return x*a.x+y*a.y+z*a.z;}
    V cross(V a) const {return {y*a.z-z*a.y,z*a.x-x*a.z,x*a.y-y*a.x};}
    V normal() const {return (*this)*(1/std::sqrt(std::max(1.e-16f,dot(*this))));}
    float axis(int i) const {return i==0?x:i==1?y:z;}
};
struct Triangle {V a,b,c;};
struct Face {float x,y,w,h; V origin,right,down;};
static_assert(sizeof(Triangle)==36 && sizeof(Face)==52);
struct Ray {V origin,dir,inv; float distance;};
struct Box {
    V lo{1e6f,1e6f,1e6f},hi{-1e6f,-1e6f,-1e6f};
    void expand(V a) {
        lo={std::min(a.x,lo.x),std::min(a.y,lo.y),std::min(a.z,lo.z)};
        hi={std::max(a.x,hi.x),std::max(a.y,hi.y),std::max(a.z,hi.z)};
    }
    bool intersects(const Ray& r) const {
        float nearT=0,farT=r.distance;
        for(int i=0;i<3;i++) {
            float a=(lo.axis(i)-r.origin.axis(i))*r.inv.axis(i);
            float b=(hi.axis(i)-r.origin.axis(i))*r.inv.axis(i);
            nearT=std::max(nearT,std::min(a,b));
            farT=std::min(farT,std::max(a,b));
            if(nearT>farT) return false;
        }
        return true;
    }
};
struct Node {Box box; int begin=0,end=0,left=0,right=0,axis=0;};
std::vector<Triangle> triangles;
std::vector<Node> nodes;

int build(int begin,int end) {
    Node n;
    for(int i=begin;i<end;++i) {
        const auto& t=triangles[i];
        n.box.expand(t.a); n.box.expand(t.b); n.box.expand(t.c);
    }
    if(end-begin<=6) {
        n.begin=begin; n.end=end;
        for(int i=begin;i<end;i++) {
            auto& t=triangles[i];
            t.b=t.b-t.a; t.c=t.c-t.a;
        }
    } else {
        V span=n.box.hi-n.box.lo;
        n.axis=span.y>span.x?1:0;
        if(span.z>span.axis(n.axis)) n.axis=2;
        const int mid=(begin+end)/2;
        std::nth_element(triangles.begin()+begin,triangles.begin()+mid,triangles.begin()+end,
            [axis=n.axis](const Triangle& a,const Triangle& b) {
                return (a.a+a.b+a.c).axis(axis)<(b.a+b.b+b.c).axis(axis);
            });
        n.left=build(begin,mid);
        n.right=build(mid,end);
    }
    nodes.push_back(n);
    return int(nodes.size())-1;
}

bool occluded(int index,const Ray& ray) {
    const auto& n=nodes[index];
    if(!n.box.intersects(ray)) return false;
    if(!n.end) {
        if(ray.dir.axis(n.axis)>0) return occluded(n.left,ray)||occluded(n.right,ray);
        return occluded(n.right,ray)||occluded(n.left,ray);
    }
    for(int i=n.begin;i<n.end;i++) {
        const auto& t=triangles[i];
        const V h=ray.dir.cross(t.c);
        const float det=h.dot(t.b);
        if(std::abs(det)<1.e-10f) continue;
        const float inv=1/det;
        const V s=ray.origin-t.a;
        const float u=inv*s.dot(h);
        if(u<0 || u>1) continue;
        const V q=s.cross(t.b);
        const float v=inv*ray.dir.dot(q);
        if(v<0 || u+v>1) continue;
        const float d=inv*t.c.dot(q);
        if(d>0.0005f && d<ray.distance) return true;
    }
    return false;
}
float reciprocal(float x) {return std::abs(x)<1.e-8f?1.e8f:1/x;}
bool clear(V p,V dir,float distance) {
    V inv{reciprocal(dir.x),reciprocal(dir.y),reciprocal(dir.z)};
    return !occluded(int(nodes.size())-1,{p,dir,inv,distance});
}

struct Light {V pos,power; float radius;};
std::vector<Light> lights;
void sources() {
    for(float s:{-1.f,1.f}) {
        lights.push_back({{s*.87f,1.65f,-.45f},{2.45f,1.22f,.49f},.067f});
        lights.push_back({{s*1.81f,1.37f,-1.36f},{1.25f,.48f,.14f},.18f});
        lights.push_back({{s*1.39f,2.13f,4.76f},{3.48f,1.59f,.693f},.118f});
        for(float z:{-.92f,5.32f})
            lights.push_back({{s*4.05f,1.85f,z},{.41f,2.43f,4.18f},.385f});
        for(float z:{.267f,4.136f})
            lights.push_back({{s*3.71f,1.51f,z},
                s<0?V{.029f,.433f,.64f}:V{.688f,.16f,.066f},.122f});
    }
    lights.push_back({{-.56f,1.48f,.96f},{.33f,1.28f,1.79f},.21f});
    lights.push_back({{.8f,1.56f,1.08f},{1.82f,.61f,.24f},.2f});
    lights.push_back({{0,1.38f,-2.18f},{.27f,2.04f,3.56f},.545f});
    lights.push_back({{2.49f,2.21f,2.2f},{5.68f,.87f,.32f},.143f});
    lights.push_back({{-2.49f,2.21f,2.2f},{4.86f,2.56f,1.28f},.126f});
    lights.push_back({{-3.61f,2.064f,2.2f},{1.46f,.86f,.366f},.121f});
    lights.push_back({{.937f,1.928f,5.928f},{.117f,1.27f,1.97f},.12f});
    lights.push_back({{-1.91f,1.255f,5.84f},{.857f,.051f,.016f},.125f});
    lights.push_back({{3.08f,1.248f,2.2f},{1.92f,.814f,.256f},.24f});
}

constexpr int samples=12;
struct Hemisphere {V dir; float length;};
std::array<Hemisphere,samples> ambient;
void directions() {
    for(int i=0;i<samples;i++) {
        const float a=2.399963f*i, radius=std::sqrt((i+.5f)/samples);
        ambient[i]={{std::cos(a)*radius,std::sin(a)*radius,std::sqrt(1-radius*radius)},i%2?.24f:.61f};
    }
}

V lighting(V p,V n,V u,V v,uint32_t hash) {
    p=p+n*.005f;
    const float angle=float(hash%1511)*.004158f;
    V x=u*std::cos(angle)+v*std::sin(angle);
    V y=n.cross(x);
    int exposed=0;
    for(const auto& sample:ambient) {
        const auto& d=sample.dir;
        if(clear(p,x*d.x+y*d.y+n*d.z,sample.length)) exposed++;
    }
    const float ao=float(exposed)/samples;
    V result=V{.093f,.13f,.177f}*(.12f+.88f*ao);
    for(const auto& l:lights) {
        V to=l.pos-p;
        const float d2=to.dot(to);
        if(d2>10.24f || to.dot(n)<=0) continue;
        const float len=std::sqrt(d2);
        const V dir=to*(1/len);
        const float lambert=n.dot(dir)*(1-std::max(0.f,(d2-6.24f)*.25f))/(pi*(.154f+d2));
        if(lambert<.005f) continue;
        const int taps=d2<3.85f?5:2;
        int visible=0;
        for(int i=0;i<taps;i++) {
            const V a=ambient[(3*i+hash)%samples].dir;
            const V t=to+(x*a.x+y*a.y)*l.radius;
            if(clear(p,t.normal(),std::max(0.f,std::sqrt(t.dot(t))-.019f))) visible++;
        }
        result=result+l.power*(lambert*float(visible)/taps);
    }
    return result*(.53f+.47f*ao);
}

int size=0;
std::vector<V> image;
void bake(const Face& f) {
    const V n=f.down.cross(f.right).normal(), u=f.right.normal(), v=n.cross(u);
    const int w=int(f.w),h=int(f.h);
    for(int i=0;i<w;i++) for(int j=0;j<h;j++) {
        int k=(int(f.y)+j)*size+int(f.x)+i;
        const V p=f.origin+f.right*((i+.15f)/(w-.7f))+f.down*((j+.15f)/(h-.7f));
        image[k]=lighting(p,n,u,v,uint32_t(k)*2654435761u);
    }
}
void resolve(const Face& f,std::vector<unsigned char>& bytes) {
    // Denoise inside each chart and copy the edge across a one-pixel gutter.
    for(int j=-1;j<=int(f.h);j++) for(int i=-1;i<=int(f.w);i++) {
        const int px=int(f.x)+i,py=int(f.y)+j;
        const int x=std::clamp(i,0,int(f.w)-1),y=std::clamp(j,0,int(f.h)-1);
        V sum;
        for(int a=-1;a<=1;a++) for(int b=-1;b<=1;b++) {
            int sx=int(f.x)+std::clamp(x+a,0,int(f.w)-1);
            int sy=int(f.y)+std::clamp(y+b,0,int(f.h)-1);
            sum=sum+image[sy*size+sx]*((a?1.f:2.f)*(b?1.f:2.f)/16.f);
        }
        for(int k=0;k<3;k++) bytes[(size*py+px)*3+k]=
            static_cast<unsigned char>(std::lround(255.f*std::sqrt(std::clamp(sum.axis(k)*.25f,0.f,1.f))));
    }
}
} // namespace

int main(int argc,char** argv) {
    if(argc!=3) return 1;
    std::ifstream file(argv[1],std::ios::binary);
    std::array<uint32_t,3> counts{};
    file.read(reinterpret_cast<char*>(counts.data()),12);
    if(!file || counts[0]>4096 || counts[0]<1 || counts[1]>500000 || !counts[1] || counts[2]>100000) return 2;
    size=int(counts[0]);
    triangles.resize(counts[1]);
    std::vector<Face> faces(counts[2]);
    file.read(reinterpret_cast<char*>(triangles.data()),triangles.size()*sizeof(Triangle));
    file.read(reinterpret_cast<char*>(faces.data()),faces.size()*sizeof(Face));
    if(!file) return 2;
    for(auto f:faces) if(!(f.x>=1 && f.y>=1 && f.w>=2 && f.h>=2 && f.x+f.w<size && f.y+f.h<size)) return 2;
    build(0,int(triangles.size()));
    sources();
    directions();
    image.resize(size*size);
    std::atomic<size_t> next(0);
    std::vector<std::thread> workers;
    for(unsigned int i=0;i<std::clamp(std::thread::hardware_concurrency()/2,1u,6u);i++)
        workers.emplace_back([&] {
            for(;;) {
                const auto f=next++;
                if(f>=faces.size()) break;
                bake(faces[f]);
            }
        });
    for(auto& worker:workers) worker.join();
    std::vector<unsigned char> rgb(3*size*size);
    for(auto f:faces) resolve(f,rgb);
    std::ofstream out(argv[2],std::ios::binary);
    out<<"P6\n"<<size<<" "<<size<<"\n255\n";
    out.write(reinterpret_cast<const char*>(rgb.data()),rgb.size());
    out.close();
    std::cout<<faces.size()<<" surfaces, "<<triangles.size()<<" shadow casters, "<<lights.size()<<" area lights\n";
    return out?0:3;
}

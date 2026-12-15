// Small, self-contained WebAssembly module. No allocator, C runtime or JS imports.
// Room coordinates are in metres. See docs/ultimate.md for the build command.
struct Vec {
    float x, y, z;
    Vec operator+(Vec b) const { return {x+b.x, y+b.y, z+b.z}; }
    Vec operator-(Vec b) const { return {x-b.x, y-b.y, z-b.z}; }
    Vec operator*(Vec b) const { return {x*b.x, y*b.y, z*b.z}; }
    Vec operator*(float k) const { return {x*k, y*k, z*k}; }
};
static float dot(Vec a, Vec b) { return a.x*b.x+a.y*b.y+a.z*b.z; }
static float positive(float a) { return a > 0 ? a : 0; }
static constexpr Vec wood{.48f,.24f,.11f}, plaster{.42f,.46f,.49f}, brass{.56f,.36f,.15f};
struct Patch {
    Vec p, normal, albedo;
    float area;
};
// A coarse proxy of the varnished counter, salvaged walls, ceiling and floor.
// The static five-bounce bake handles the fixed lights separately.
static constexpr Patch room[] = {
    {{-1.45f,.864f,.53f},{0,1,0},wood,.85f}, {{-.48f,.864f,.53f},{0,1,0},wood,.85f},
    {{ .48f,.864f,.53f},{0,1,0},wood,.85f}, {{1.45f,.864f,.53f},{0,1,0},wood,.85f},
    {{-1.7f,1.48f,-1.8f},{0,0,1},wood,2}, {{1.7f,1.48f,-1.8f},{0,0,1},wood,2},
    {{0,.55f,-1.9f},{0,0,1},brass,1}, {{0,2.51f,-1.9f},{0,0,1},plaster,1.3f},
    {{-1.2f,3.45f,0},{0,-1,0},plaster,5}, {{1.2f,3.45f,0},{0,-1,0},plaster,5},
    {{-1.9f,3.45f,3.7f},{0,-1,0},plaster,6}, {{1.9f,3.45f,3.7f},{0,-1,0},plaster,6},
    {{-2.8f,.03f,2.2f},{0,1,0},plaster,4}, {{2.8f,.03f,2.2f},{0,1,0},plaster,4},
    {{0,.03f,1.9f},{0,1,0},wood,4}, {{0,.03f,4.9f},{0,1,0},plaster,6},
    {{-4.1f,1.5f,2.2f},{1,0,0},wood,4}, {{4.1f,1.5f,2.2f},{-1,0,0},brass,4},
    {{-4.1f,1.5f,5},{1,0,0},plaster,3}, {{4.1f,1.5f,5},{-1,0,0},plaster,3},
    {{-1.8f,1.4f,6.3f},{0,0,-1},plaster,5}, {{1.8f,1.4f,6.3f},{0,0,-1},plaster,5}
};
static constexpr int N=sizeof(room)/sizeof(room[0]), W=16, H=8, D=16;
static float link[N][N], field[W*H*D][N];
static unsigned char pixels[W*H*D][4];
struct Light { Vec p, rgb; };
static Light lights[6];

static float visibility(Vec p, const Patch &source) {
    Vec d=p-source.p;
    float r2=dot(d,d);
    return positive(dot(d,source.normal))*source.area /
        (__builtin_sqrtf(r2+.015f)*(3.141593f*r2+source.area));
}

// Cache the geometric terms once. Normalize each row to avoid reflecting
// more energy than arrives at the receiver when the coarse patches overlap.
extern "C" __attribute__((export_name("init"))) unsigned char* init() {
    for (int i=0;i<N;++i) {
        float total=0;
        for (int j=0;j<N;++j) {
            Vec d=room[j].p-room[i].p;
            float cosine=positive(dot(d,room[i].normal))/__builtin_sqrtf(dot(d,d)+.015f);
            total+=link[i][j]=visibility(room[i].p,room[j])*cosine;
        }
        if (total>1) for (float &f:link[i]) f/=total;
    }
    for (int z=0;z<D;++z) for (int y=0;y<H;++y) for (int x=0;x<W;++x) {
        Vec p{(x+.5f)*8.4f/W-4.2f,(y+.5f)*3.5f/H,(z+.5f)*8.4f/D-2};
        auto &row=field[(z*H+y)*W+x];
        for (int j=0;j<N;++j) row[j]=visibility(p,room[j]);
    }
    return pixels[0];
}
extern "C" __attribute__((export_name("lights"))) Light* lightBuffer() { return lights; }

static unsigned char encode(float x) {
    return x>=1 ? 255 : static_cast<unsigned char>(__builtin_sqrtf(positive(x))*255+.5f);
}
extern "C" __attribute__((export_name("illuminate"))) void illuminate() {
    Vec first[N], reflected[N];
    for (int i=0;i<N;++i) {
        const auto &wall=room[i];
        Vec incoming{};
        for (const auto &light:lights) {
            Vec d=light.p-wall.p;
            float r2=dot(d,d);
            float normal=positive(dot(d,wall.normal))/__builtin_sqrtf(r2+.015f);
            incoming=incoming+light.rgb*(normal/(.22f+r2));
        }
        first[i]=incoming*wall.albedo;
    }
    for (int i=0;i<N;++i) {
        Vec second{};
        for (int j=0;j<N;++j) second=second+first[j]*link[i][j];
        reflected[i]=first[i]+second*room[i].albedo;
    }
    for (int k=0;k<W*H*D;++k) {
        Vec c{};
        for (int j=0;j<N;++j) c=c+reflected[j]*field[k][j];
        pixels[k][0]=encode(c.x);
        pixels[k][1]=encode(c.y);
        pixels[k][2]=encode(c.z);
        pixels[k][3]=255;
    }
}

// Absolute time keeps the result independent of dropped frames and sleep.
// Each row holds six inputs and three outputs, shared with the JS renderer.
struct Coin { float age, up, vx, vz, radius, halfWidth, height, travel, life; };
static Coin batch[80];
extern "C" __attribute__((export_name("coins"))) Coin* coinBuffer() { return batch; }
extern "C" __attribute__((export_name("advance"))) void advance(unsigned count) {
    constexpr float gravity=9.81f;
    for (unsigned i=0;i<count && i<80;++i) {
        auto &c=batch[i];
        const float t=positive(c.age);
        c.height=t*(c.up-.5f*gravity*t);
        c.travel=t;
        c.life=2.24f*c.up/gravity;
        if (c.halfWidth<=0) continue; // Free flight for the bell and reel chute.
        float floor=c.radius-.041f;
        float impact=__builtin_sqrtf(c.up*c.up-2*gravity*floor);
        float hit=(c.up+impact)/gravity;
        const float z=.224f+c.vz*hit;
        const bool felt=__builtin_fabsf(c.vx*hit)<c.halfWidth && z>=0 && z<.525f;
        if (!felt) { // Past the edge of the baize, hit the lower wooden bar.
            floor-=.025f;
            impact=__builtin_sqrtf(c.up*c.up-2*gravity*floor);
            hit=(c.up+impact)/gravity;
        }
        const float rebound=impact*(felt?.32f:.48f);
        const float second=2*rebound/gravity;
        c.life=hit+second*1.32f;
        if (t<=hit) continue;
        float dt=t-hit, speed=rebound;
        const float friction=felt?.42f:.63f;
        c.travel=hit+dt*friction;
        if (dt>second) {
            dt-=second;
            speed*=.32f;
            c.travel=hit+second*friction+dt*friction*.45f;
        }
        c.height=floor+positive(dt*(speed-.5f*gravity*dt));
    }
}

// Offline diffuse light transport for the tavern. Metres, Y up, rear wall at Z = -2.
// Build with a C++17 compiler, then run: ultimate-gi web/assets/ultimate/irradiance.bin
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <fstream>
#include <iostream>
#include <vector>

struct Vec {
    double x, y, z;
    Vec operator+(Vec b) const { return {x + b.x, y + b.y, z + b.z}; }
    Vec operator-(Vec b) const { return {x - b.x, y - b.y, z - b.z}; }
    Vec operator*(Vec b) const { return {x * b.x, y * b.y, z * b.z}; }
    Vec operator*(double f) const { return {x * f, y * f, z * f}; }
};
double dot(Vec a, Vec b) { return a.x*b.x + a.y*b.y + a.z*b.z; }
double length(Vec v) { return std::sqrt(dot(v, v)); }

struct Patch {
    Vec p, normal, albedo, emission;
    double area;
};
const double pi = 3.141592653589793;
const Vec oak{.37, .17, .075}, iron{.115, .14, .165}, brass{.47, .285, .12};

// Opaque boxes are inset so endpoints can sit on a surface.
bool intersects(Vec a, Vec b, Vec lo, Vec hi) {
    double nearT = .0001, farT = .9999;
    auto slab = [&](double start, double end, double bottom, double top) {
        if (std::abs(end - start) < 1e-9) return start >= bottom && start <= top;
        double l = (bottom - start) / (end - start), h = (top - start) / (end - start);
        nearT = std::max(nearT, std::min(l, h));
        farT = std::min(farT, std::max(l, h));
        return nearT < farT;
    };
    return slab(a.y,b.y,lo.y,hi.y) && slab(a.z,b.z,lo.z,hi.z) && slab(a.x,b.x,lo.x,hi.x);
}
bool blocked(Vec a, Vec b) {
    return intersects(a,b,{-2.719,.001,.321},{2.719,.859,1.029}) ||
           intersects(a,b,{3.211,.001,1.721},{3.749,1.899,2.679}) ||
           intersects(a,b,{-4.199,.001,1.001},{-3.391,.779,3.399}) ||
           intersects(a,b,{.151,.001,5.561},{2.059,.769,6.399});
}

std::vector<Patch> room() {
    std::vector<Patch> patches;
    auto rect = [&](Vec origin, Vec u, Vec v, Vec n, Vec albedo, Vec light = Vec{}) {
        int w = int(std::ceil(length(u) / .38)), h = int(std::ceil(length(v) / .38));
        double area = length(u) * length(v) / (w*h);
        for (int j = 0; j < h; ++j) for (int i = 0; i < w; ++i) {
            Vec p = origin + u * ((i+.5)/w) + v * ((j+.5)/h);
            Vec e = light;
            if (p.z == -2 && n.z > 0) {
                double dy = p.y - 1.38;
                if (p.x*p.x + dy*dy < .71) e = {.19, 1.65, 2.3}; // port window
                if (std::abs(p.x) > 1.29 && std::abs(p.x) < 2.32 && p.y > .59 && p.y < 2.22)
                    e = {3.4, 1.05, .23};
            }
            const double bay = std::abs(std::abs(p.z-2.2)-3.12);
            if (std::abs(p.x)>4.19 && bay<.72 && p.y>.92 && p.y<2.72) e = {.27,1.68,2.8};
            patches.push_back({p, n, albedo, e, area});
        }
    };
    const Vec stone{.185,.193,.187};
    Vec width{8.4,0,0}, height{0,3.5,0}, depth{0,0,8.4};
    rect({-4.2,0,-2}, width, height, {0,0,1}, stone);
    rect({-4.2,0,6.4}, width, height, {0,0,-1}, stone);
    rect({-4.2,0,-2}, width, depth, {0,1,0}, stone);
    rect({-4.2,3.5,-2}, width, depth, {0,-1,0}, iron);
    for (int s : {-1,1}) {
        rect({4.2*s,0,-2}, depth, height, {-1.*s,0,0}, stone);
        rect({.87*s-.14,1.84,-.59}, {.28,0,0}, {0,0,.28}, {0,-1,0}, brass, {13,5.1,1.7});
        rect({2.49*s-.16,2.34,2.04}, {.32,0,0}, {0,0,.32}, {0,-1,0}, iron,
            s>0?Vec{13,1.4,.52}:Vec{11,6.3,2.6});
        rect({1.39*s-.18,2.25,4.58}, {.36,0,0}, {0,0,.36}, {0,-1,0}, iron, {12,6.4,2.68});
    }
    const Vec counter{5.44,0,0};
    rect({-2.72,.86,.32}, counter, {0,0,.71}, {0,1,0}, oak);
    rect({-2.72,0,.32}, counter, {0,.86,0}, {0,0,-1}, iron);
    rect({-2.72,0,1.03}, counter, {0,.86,0}, {0,0,1}, brass);
    // East arcade, west dispatch desk and the radio at the rear.
    rect({3.21,.4,1.72},{0,1.5,0},{0,0,.96},{-1,0,0},brass,{3.15,.82,.26});
    rect({3.21,1.9,1.72},{.54,0,0},{0,0,.96},{0,1,0},iron);
    rect({-4.2,.78,1.0},{.81,0,0},{0,0,2.4},{0,1,0},oak);
    rect({-3.8,2.15,1.3},{.18,0,0},{0,0,1.8},{0,-1,0},iron,{3.2,2.42,1.2});
    rect({.15,.77,5.56},{1.91,0,0},{0,0,.84},{0,1,0},oak);
    rect({.18,1.98,6.07},{1.33,0,0},{0,.14,0},{0,0,-1},iron,{.57,4.8,6.2});
    rect({-1.1,.89,.34}, {2.2,0,0}, {0,0,.048}, {0,1,0}, iron, {.25,3.7,4.3});
    return patches;
}

// Differential form factors with a finite-area denominator at short distances.
double weight(Vec receiver, Vec normal, const Patch& q, bool probe = false) {
    Vec d = q.p - receiver;
    double r2 = dot(d,d);
    double from = -dot(q.normal,d), to = probe ? std::sqrt(r2) : dot(normal,d);
    if (to <= 0 || from <= 0 || blocked(receiver,q.p)) return 0;
    return (from*to/r2) * q.area / (pi*r2 + q.area);
}

int main(int argc, char** argv) {
    if (argc != 2) return 1;
    auto p = room();
    struct Link { size_t source; double value; };
    std::vector<std::vector<Link>> links(p.size());
    std::vector<Vec> bounce, reflected(p.size());
    for (size_t i = 0; i < p.size(); ++i) {
        bounce.push_back(p[i].emission);
        double sum = 0;
        for (size_t j = 0; j < p.size(); ++j) {
            double w = weight(p[i].p,p[i].normal,p[j]);
            if (w > 0) links[i].push_back({j,w});
            sum += w;
        }
        for (auto& l : links[i]) l.value /= std::max(1.,sum);
    }
    double prev = 0;
    for (int k = 0; k < 5; ++k) {
        std::vector<Vec> next(p.size());
        double energy = 0;
        for (size_t i = 0; i < p.size(); ++i) {
            Vec incident{};
            for (auto l : links[i]) incident = incident + bounce[l.source] * l.value;
            next[i] = incident * p[i].albedo;
            reflected[i] = reflected[i] + next[i];
            energy += length(next[i]) * p[i].area;
        }
        std::cout << "bounce " << k+1 << " energy " << energy << '\n';
        if (!(energy > 0) || (k && energy >= prev)) return 2;
        prev = energy;
        bounce.swap(next);
    }
    // X varies fastest. RGB uses square-root encoding. Alpha is opaque for a filterable RGBA8 volume.
    std::ofstream out(argv[1], std::ios::binary);
    constexpr int W = 32, H = 14, D = 32;
    for (int z = 0; z < D; ++z) for (int y = 0; y < H; ++y) for (int x = 0; x < W; ++x) {
        Vec probe{-4.2 + (x+.5)*8.4/W, (y+.5)*3.5/H, -2 + (z+.5)*8.4/D};
        Vec indirect{};
        for (size_t i = 0; i < p.size(); ++i)
            indirect = indirect + reflected[i] * (weight(probe,{},p[i],true)*.25);
        for (double v : {indirect.x, indirect.y, indirect.z})
            out.put(char(std::lround(std::sqrt(std::clamp(v,0.,1.))*255)));
        out.put('\xff');
    }
    out.close();
    return out ? 0 : 3;
}

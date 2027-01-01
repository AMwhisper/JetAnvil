#include "preview.hpp"
#include <arpa/inet.h>
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <string>
#include <vector>

namespace jetanvil::viz::detail {

namespace {
constexpr std::size_t limit = 4 * 1024 * 1024;
struct TooLarge {};

// Fixed-quality, baseline sequential JPEG (ITU-T T.81, Annex K tables).
// Keep this encoder private. It never loads an external codec or decodes user input.
class JpegEncoder {
    typedef float V __attribute__((vector_size(32)));
    typedef std::int32_t I __attribute__((vector_size(32)));
    struct Huffman {
        std::uint16_t code[256];
        std::uint8_t length[256];
    };
    struct Channel {
        V scale[8];
        Huffman dc, ac;
    };
    Channel luma_{}, chroma_{};
    std::string head_, out_;
    std::uint64_t bits_ = 0;
    int count_ = 0;

    static constexpr std::uint8_t zigzag[64] = {0,  1,  8,  16, 9,  2,  3,  10, 17, 24, 32, 25, 18, 11, 4,  5,
                                                12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6,  7,  14, 21, 28,
                                                35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51,
                                                58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63};
    static constexpr std::uint8_t quantY[64] = {
        16, 11,  10,  16, 24, 40, 51, 61, 12,  12,  14,  19,  26, 58, 60, 55,  14,  13,  16,  24, 40, 57,
        69, 56,  14,  17, 22, 29, 51, 87, 80,  62,  18,  22,  37, 56, 68, 109, 103, 77,  24,  35, 55, 64,
        81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98,  112, 100, 103, 99};
    static constexpr std::uint8_t quantC[16] = {17, 18, 24, 47, 18, 21, 26, 66,
                                                24, 26, 56, 99, 47, 66, 99, 99}; // The rest is 99.
    static constexpr std::uint8_t dcBits[2][16] = {{0, 1, 5, 1, 1, 1, 1, 1, 1},
                                                   {0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1}};
    static constexpr std::uint8_t acBits[2][16] = {{0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d},
                                                   {0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 0x77}};
    // The first symbols of both tables. The others follow in rising order, see symbols().
    static constexpr std::uint8_t acFirst[2][43] = {
        {0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13,
         0x51, 0x61, 0x07, 0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42,
         0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0, 0x24, 0x33, 0x62, 0x72, 0x82},
        {0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21, 0x31, 0x06, 0x12, 0x41, 0x51, 0x07, 0x61,
         0x71, 0x13, 0x22, 0x32, 0x81, 0x08, 0x14, 0x42, 0x91, 0xa1, 0xb1, 0xc1, 0x09, 0x23, 0x33,
         0x52, 0xf0, 0x15, 0x62, 0x72, 0xd1, 0x0a, 0x16, 0x24, 0x34, 0xe1, 0x25, 0xf1}};

    static std::vector<std::uint8_t> symbols(int table) {
        const int first = table ? 43 : 37;
        std::vector<std::uint8_t> all(acFirst[table], acFirst[table] + first);
        for (int s = 1; s < 256; ++s)
            if ((s & 15) >= 1 && (s & 15) <= 10 && std::find(all.begin(), all.end(), s) == all.end())
                all.push_back(static_cast<std::uint8_t>(s));
        return all;
    }
    void segment(int marker, const std::string& body) {
        const auto size = body.size() + 2;
        head_ += '\xff';
        head_ += static_cast<char>(marker);
        head_ += static_cast<char>(size >> 8);
        head_ += static_cast<char>(size);
        head_ += body;
    }
    void table(Huffman& h, int id, const std::uint8_t (&lengths)[16], const std::vector<std::uint8_t>& values) {
        std::string body(1, static_cast<char>(id));
        body.append(reinterpret_cast<const char*>(lengths), 16)
            .append(reinterpret_cast<const char*>(values.data()), values.size());
        segment(0xc4, body);
        unsigned code = 0, at = 0;
        for (int length = 1; length <= 16; ++length, code <<= 1)
            for (int i = 0; i < lengths[length - 1]; ++i) {
                h.code[values[at]] = static_cast<std::uint16_t>(code++);
                h.length[values[at++]] = static_cast<std::uint8_t>(length);
            }
    }
    void put(unsigned code, int length) {
        bits_ = bits_ << length | code;
        count_ += length;
        if (count_ < 32) return;
        if (out_.size() > limit - 4) throw TooLarge{};
        const auto word = static_cast<std::uint32_t>(bits_ >> (count_ - 32));
        if ((word & ~(word + 0x01010101u) & 0x80808080u) == 0) { // No byte is 0xff.
            const std::uint32_t big = htonl(word);
            out_.append(reinterpret_cast<const char*>(&big), 4);
            count_ -= 32;
        } else
            drain();
    }
    void drain() {
        while (count_ >= 8) {
            const auto byte = static_cast<unsigned char>(bits_ >> (count_ -= 8));
            if (out_.size() > limit - (byte == 0xff ? 2u : 1u)) throw TooLarge{};
            out_ += static_cast<char>(byte);
            if (byte == 0xff) out_ += '\0';
        }
    }
    static void transform(V (&d)[8]) { // Arai, Agui and Nakajima. Eight columns at once.
        const V t0 = d[0] + d[7], t7 = d[0] - d[7], t1 = d[1] + d[6], t6 = d[1] - d[6], t2 = d[2] + d[5],
                t5 = d[2] - d[5], t3 = d[3] + d[4], t4 = d[3] - d[4];
        const V a = t0 + t3, b = t1 + t2, c = t0 - t3, z1 = (t1 - t2 + c) * .707106781f;
        d[0] = a + b;
        d[4] = a - b;
        d[2] = c + z1;
        d[6] = c - z1;
        const V e = t4 + t5, f = (t5 + t6) * .707106781f, g = t6 + t7, z5 = (e - g) * .382683433f;
        const V z2 = .541196100f * e + z5, z4 = 1.306562965f * g + z5, p = t7 + f, q = t7 - f;
        d[5] = q + z2;
        d[3] = q - z2;
        d[1] = p + z4;
        d[7] = p - z4;
    }
    static void turn(V (&d)[8]) {
        for (int i = 0; i < 8; ++i)
            for (int j = i + 1; j < 8; ++j) {
                const float t = d[i][j];
                d[i][j] = d[j][i];
                d[j][i] = t;
            }
    }
    void block(const float* at, std::ptrdiff_t step, Channel& ch, int& last) {
        V d[8];
        for (int i = 0; i < 8; ++i)
            std::memcpy(&d[i], at + i * step, sizeof(V));
        transform(d);
        turn(d);
        transform(d);
        turn(d);
        alignas(32) std::int32_t q[64];
        for (int i = 0; i < 8; ++i) {
            const I r = __builtin_convertvector(d[i] * ch.scale[i] + 16384.5f, I) - 16384;
            std::memcpy(q + 8 * i, &r, sizeof r);
        }
        const auto number = [this](int value, int size) {
            put(static_cast<unsigned>(value < 0 ? value + (1 << size) - 1 : value), size);
        };
        const auto size = [](int value) {
            return value ? 32 - __builtin_clz(static_cast<unsigned>(std::abs(value))) : 0;
        };
        const int change = q[0] - last;
        last = q[0];
        int n = size(change);
        put(ch.dc.code[n], ch.dc.length[n]);
        number(change, n);
        int zeros = 0;
        std::uint64_t set = 0;
        std::int32_t z[64];
        for (int k = 1; k < 64; ++k) {
            z[k] = q[zigzag[k]];
            set |= static_cast<std::uint64_t>(z[k] != 0) << k;
        }
        for (int k = 0; set; set &= set - 1) {
            const int next = __builtin_ctzll(set), value = z[next];
            zeros = next - k - 1;
            k = next;
            for (; zeros > 15; zeros -= 16)
                put(ch.ac.code[0xf0], ch.ac.length[0xf0]);
            n = size(value);
            put(ch.ac.code[zeros << 4 | n], ch.ac.length[zeros << 4 | n]);
            number(value, n);
        }
        if (!z[63]) put(ch.ac.code[0], ch.ac.length[0]);
    }

  public:
    JpegEncoder() {
        static constexpr float aan[8] = {1.f, 1.387039845f, 1.306562965f, 1.175875602f,
                                         1.f, .785694958f,  .541196100f,  .275899379f};
        constexpr int percent = 50; // Equivalent to quality 75.
        head_ = "\xff\xd8";
        segment(0xe0, std::string("JFIF\0\1\1\0\0\1\0\1\0\0", 14));
        for (int t = 0; t < 2; ++t) {
            std::string body(1, static_cast<char>(t));
            int q[64];
            for (int i = 0; i < 64; ++i) {
                const int base = !t ? quantY[i] : i / 8 < 4 && i % 8 < 4 ? quantC[i / 8 * 4 + i % 8] : 99;
                q[i] = std::clamp((base * percent + 50) / 100, 1, 255);
                (t ? chroma_ : luma_).scale[i / 8][i % 8] =
                    1 / (static_cast<float>(q[i]) * aan[i / 8] * aan[i % 8] * 8);
            }
            for (int k : zigzag)
                body += static_cast<char>(q[k]);
            segment(0xdb, body);
        }
        std::vector<std::uint8_t> sizes(12);
        for (std::size_t i = 0; i < sizes.size(); ++i)
            sizes[i] = static_cast<std::uint8_t>(i);
        table(luma_.dc, 0x00, dcBits[0], sizes);
        table(luma_.ac, 0x10, acBits[0], symbols(0));
        table(chroma_.dc, 0x01, dcBits[1], sizes);
        table(chroma_.ac, 0x11, acBits[1], symbols(1));
    }

    std::string encode(const Picture& in, const std::atomic<std::uint64_t>& generation) {
        const bool color = in.channels > 1;
        const int w = in.width, h = in.height, side = color ? 16 : 8, across = (w + side - 1) / side * side;
        std::string frame{'\x08',
                          static_cast<char>(h >> 8),
                          static_cast<char>(h),
                          static_cast<char>(w >> 8),
                          static_cast<char>(w),
                          static_cast<char>(color ? 3 : 1)};
        frame += color ? std::string("\1\x22\0\2\x11\1\3\x11\1", 9) : std::string("\1\x11\0", 3);
        segment(0xc0, frame);
        segment(0xda, color ? std::string("\3\1\0\2\x11\3\x11\0\x3f\0", 10) : std::string("\1\1\0\0\x3f\0", 6));
        out_ = std::move(head_);
        out_.reserve(out_.size() + static_cast<std::size_t>(w) * static_cast<std::size_t>(h) / 3 + 1024);
        int lastY = 0, lastCb = 0, lastCr = 0;
        const int red = in.rgb ? 0 : 2, blue = 2 - red;
        std::vector<float> y(static_cast<std::size_t>(across * side)),
            cb(color ? static_cast<std::size_t>(across / 2) * 8 : 0), cr(cb.size());
        std::vector<std::int32_t> sumB(static_cast<std::size_t>(across / 2)), sumR(sumB.size());
        for (int top = 0; top < h; top += side) {
            if (generation.load(std::memory_order_relaxed) != in.generation) return {};
            for (int r = 0; r < side; ++r) {
                const unsigned char* row = in.pixels.get() + std::min(top + r, h - 1) * w * in.channels;
                float* line = y.data() + r * across;
                if (!color)
                    for (int x = 0; x < w; ++x)
                        line[x] = static_cast<float>(row[x]) - 128;
                else {
                    if (r % 2 == 0) {
                        std::fill(sumB.begin(), sumB.end(), 0);
                        std::fill(sumR.begin(), sumR.end(), 0);
                    }
                    const int c = in.channels;
                    for (int x = 0; x < w; ++x) {
                        const int R = row[x * c + red], G = row[x * c + 1], B = row[x * c + blue];
                        line[x] = static_cast<float>(19595 * R + 38470 * G + 7471 * B) * (1.f / 65536) - 128;
                    }
                    for (int x = 0; x < across; ++x) {
                        const unsigned char* p = row + std::min(x, w - 1) * c;
                        const int R = p[red], G = p[1], B = p[blue];
                        sumB[static_cast<std::size_t>(x / 2)] += -11059 * R - 21709 * G + 32768 * B;
                        sumR[static_cast<std::size_t>(x / 2)] += 32768 * R - 27439 * G - 5329 * B;
                    }
                    if (r % 2)
                        for (int x = 0; x < across / 2; ++x) {
                            cb[static_cast<std::size_t>(r / 2 * (across / 2) + x)] =
                                static_cast<float>(sumB[static_cast<std::size_t>(x)]) * (1.f / 262144);
                            cr[static_cast<std::size_t>(r / 2 * (across / 2) + x)] =
                                static_cast<float>(sumR[static_cast<std::size_t>(x)]) * (1.f / 262144);
                        }
                }
                for (int x = w; x < across; ++x)
                    line[x] = line[w - 1];
            }
            for (int x = 0; x < across; x += side) {
                for (int i = 0; i < side * side / 64; ++i)
                    block(y.data() + i / 2 * 8 * across + x + i % 2 * 8, across, luma_, lastY);
                if (color) {
                    block(cb.data() + x / 2, across / 2, chroma_, lastCb);
                    block(cr.data() + x / 2, across / 2, chroma_, lastCr);
                }
            }
        }
        drain();
        if (count_) put((1u << (8 - count_)) - 1, 8 - count_);
        drain();
        if (out_.size() > limit - 2) return {};
        out_ += "\xff\xd9";
        return std::move(out_);
    }
};

} // namespace

std::string encodeJpeg(const Picture& frame, const std::atomic<std::uint64_t>& generation) {
    try {
        return JpegEncoder{}.encode(frame, generation);
    } catch (const TooLarge&) {
        return {};
    }
}

} // namespace jetanvil::viz::detail

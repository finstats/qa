//! CPython's `random` module, draw for draw.
//!
//! The API and browser checks were written against the exact data the Python generators produced (the
//! same plays on the same evenings, the same people in the same films), so a port that is merely
//! "similarly random" would quietly move every number a check asserts. This is the Mersenne Twister
//! CPython uses, seeded the way CPython seeds it, with each method written the way `random.py` in 3.14
//! spells it, so that a seed here gives the very sequence a seed there gave.

use sha2::{Digest, Sha512};

const N: usize = 624;
const M: usize = 397;

pub struct Random {
    mt: [u32; N],
    mti: usize,
}

impl Random {
    /// `random.Random(n)` / `random.seed(n)` for an int: every 32-bit word of `abs(n)`, least significant first.
    pub fn new(seed: u64) -> Random {
        let mut key = vec![seed as u32];
        if seed >> 32 != 0 {
            key.push((seed >> 32) as u32);
        }
        Random::from_key(&key)
    }

    /// `random.seed(s)` for a str, version 2: the UTF-8 bytes with their SHA-512 appended, read as one
    /// big-endian integer, and that integer's words used as the key.
    pub fn from_str(s: &str) -> Random {
        let mut bytes = s.as_bytes().to_vec();
        bytes.extend_from_slice(&Sha512::digest(s.as_bytes()));
        // An integer has no leading zero bytes, so neither may the key made of it.
        let start = bytes.iter().position(|&b| b != 0).unwrap_or(bytes.len());
        let digits = &bytes[start..];
        let mut key: Vec<u32> = digits.rchunks(4).map(|c| c.iter().fold(0u32, |a, &b| (a << 8) | b as u32)).collect();
        if key.is_empty() {
            key.push(0);
        }
        Random::from_key(&key)
    }

    fn from_key(key: &[u32]) -> Random {
        let mut r = Random { mt: [0; N], mti: N + 1 };
        r.init_genrand(19650218);
        let (mut i, mut j) = (1usize, 0usize);
        let mut k = N.max(key.len());
        while k > 0 {
            r.mt[i] = (r.mt[i] ^ (r.mt[i - 1] ^ (r.mt[i - 1] >> 30)).wrapping_mul(1664525)).wrapping_add(key[j]).wrapping_add(j as u32);
            i += 1;
            j += 1;
            if i >= N {
                r.mt[0] = r.mt[N - 1];
                i = 1;
            }
            if j >= key.len() {
                j = 0;
            }
            k -= 1;
        }
        k = N - 1;
        while k > 0 {
            r.mt[i] = (r.mt[i] ^ (r.mt[i - 1] ^ (r.mt[i - 1] >> 30)).wrapping_mul(1566083941)).wrapping_sub(i as u32);
            i += 1;
            if i >= N {
                r.mt[0] = r.mt[N - 1];
                i = 1;
            }
            k -= 1;
        }
        r.mt[0] = 0x8000_0000;
        r
    }

    fn init_genrand(&mut self, s: u32) {
        self.mt[0] = s;
        for i in 1..N {
            self.mt[i] = 1812433253u32.wrapping_mul(self.mt[i - 1] ^ (self.mt[i - 1] >> 30)).wrapping_add(i as u32);
        }
        self.mti = N;
    }

    fn genrand(&mut self) -> u32 {
        const MAG01: [u32; 2] = [0, 0x9908_b0df];
        if self.mti >= N {
            for kk in 0..N {
                let y = (self.mt[kk] & 0x8000_0000) | (self.mt[(kk + 1) % N] & 0x7fff_ffff);
                self.mt[kk] = self.mt[(kk + M) % N] ^ (y >> 1) ^ MAG01[(y & 1) as usize];
            }
            self.mti = 0;
        }
        let mut y = self.mt[self.mti];
        self.mti += 1;
        y ^= y >> 11;
        y ^= (y << 7) & 0x9d2c_5680;
        y ^= (y << 15) & 0xefc6_0000;
        y ^ (y >> 18)
    }

    /// `random()`: 53 bits from two draws.
    pub fn random(&mut self) -> f64 {
        let a = (self.genrand() >> 5) as f64;
        let b = (self.genrand() >> 6) as f64;
        (a * 67108864.0 + b) * (1.0 / 9007199254740992.0)
    }

    /// `getrandbits(k)`, for k up to 64: whole words least significant first, the last one cut down from the top.
    pub fn getrandbits(&mut self, k: u32) -> u64 {
        if k == 0 {
            return 0;
        }
        if k <= 32 {
            return (self.genrand() >> (32 - k)) as u64;
        }
        assert!(k <= 64, "getrandbits beyond 64 bits is not needed here");
        let lo = self.genrand() as u64;
        let hi = (self.genrand() >> (64 - k)) as u64;
        lo | (hi << 32)
    }

    /// `_randbelow(n)`: draw `n.bit_length()` bits until the number is below n.
    pub fn randbelow(&mut self, n: u64) -> u64 {
        let k = 64 - n.leading_zeros();
        let mut r = self.getrandbits(k);
        while r >= n {
            r = self.getrandbits(k);
        }
        r
    }

    /// `randrange(start, stop)`.
    pub fn randrange(&mut self, start: i64, stop: i64) -> i64 {
        assert!(stop > start, "empty range in randrange({start}, {stop})");
        start + self.randbelow((stop - start) as u64) as i64
    }

    /// `randint(a, b)`, both ends included.
    pub fn randint(&mut self, a: i64, b: i64) -> i64 {
        self.randrange(a, b + 1)
    }

    pub fn choice<'a, T>(&mut self, seq: &'a [T]) -> &'a T {
        assert!(!seq.is_empty(), "Cannot choose from an empty sequence");
        &seq[self.randbelow(seq.len() as u64) as usize]
    }

    /// `choices(population, weights)[0]`: the weights summed left to right as Python's `accumulate` does,
    /// then `bisect_right` on `random() * total` over all but the last.
    pub fn choices_one<'a, T>(&mut self, population: &'a [T], weights: &[f64]) -> &'a T {
        assert_eq!(population.len(), weights.len());
        let mut cum = Vec::with_capacity(weights.len());
        let mut acc = 0.0;
        for (i, w) in weights.iter().enumerate() {
            acc = if i == 0 { *w } else { acc + w };
            cum.push(acc);
        }
        let total = cum[cum.len() - 1];
        let x = self.random() * total;
        let hi = population.len() - 1;
        let at = cum[..hi].partition_point(|c| *c <= x);
        &population[at]
    }

    /// `sample(population, k)`, with whichever of CPython's two algorithms it picks for these sizes.
    pub fn sample<T: Clone>(&mut self, population: &[T], k: usize) -> Vec<T> {
        let n = population.len();
        assert!(k <= n, "Sample larger than population or is negative");
        let mut setsize = 21usize;
        if k > 5 {
            setsize += 4usize.pow(((k * 3) as f64).log(4.0).ceil() as u32);
        }
        let mut result = Vec::with_capacity(k);
        if n <= setsize {
            let mut pool = population.to_vec();
            for i in 0..k {
                let j = self.randbelow((n - i) as u64) as usize;
                result.push(pool[j].clone());
                pool[j] = pool[n - i - 1].clone();
            }
        } else {
            let mut selected = std::collections::HashSet::new();
            for _ in 0..k {
                let mut j = self.randbelow(n as u64) as usize;
                while selected.contains(&j) {
                    j = self.randbelow(n as u64) as usize;
                }
                selected.insert(j);
                result.push(population[j].clone());
            }
        }
        result
    }

    pub fn shuffle<T>(&mut self, x: &mut [T]) {
        for i in (1..x.len()).rev() {
            let j = self.randbelow((i + 1) as u64) as usize;
            x.swap(i, j);
        }
    }

    pub fn uniform(&mut self, a: f64, b: f64) -> f64 {
        a + (b - a) * self.random()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Every expected value here was printed by CPython 3.14's own `random`.

    #[test]
    fn an_int_seed_gives_cpythons_floats() {
        let mut r = Random::new(7);
        assert_eq!([r.random(), r.random(), r.random()], [0.32383276483316237, 0.15084917392450192, 0.6509344730398537]);
    }

    #[test]
    fn randint_and_getrandbits_follow_the_same_stream() {
        let mut r = Random::new(7);
        let got: Vec<i64> = (0..5).map(|_| r.randint(0, 980)).collect();
        assert_eq!(got, [331, 970, 154, 404, 666]);
        assert_eq!(r.getrandbits(32), 207388624);
    }

    #[test]
    fn a_str_seed_goes_through_sha512() {
        let mut r = Random::from_str("bulk-20260926");
        assert_eq!(r.random(), 0.9876990545262386);
        assert_eq!(r.randrange(10_000_000, 40_000_000), 18791526);
        assert_eq!(r.getrandbits(40), 586721104347);
        assert_eq!(Random::from_str("Mara Okafor").random(), 0.40987600182452455);
    }

    #[test]
    fn a_seed_wider_than_one_word_uses_both() {
        assert_eq!(Random::new((1 << 40) + 5).random(), 0.5043802970418443);
    }

    #[test]
    fn shuffle_sample_choices_and_uniform_match() {
        let mut r = Random::new(11);
        let mut x: Vec<i32> = (0..10).collect();
        r.shuffle(&mut x);
        assert_eq!(x, [2, 6, 0, 1, 5, 4, 3, 9, 8, 7]);
        let pop: Vec<i32> = (0..18).collect();
        assert_eq!(r.sample(&pop, 4), [5, 3, 14, 4]);
        let got: Vec<&str> = (0..5).map(|_| *r.choices_one(&["a", "b", "c"], &[0.7, 0.22, 0.08])).collect();
        assert_eq!(got, ["a", "a", "b", "a", "a"]);
        assert_eq!(r.uniform(5.8, 8.6), 6.909247934083057);
    }

    #[test]
    fn a_large_sample_uses_the_set_algorithm() {
        let pop: Vec<i32> = (0..100).collect();
        assert_eq!(Random::new(3).sample(&pop, 7), [30, 75, 69, 16, 47, 77, 60]);
    }
}

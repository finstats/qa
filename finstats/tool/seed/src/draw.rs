//! The little of Pillow the posters and portraits need: translucent shapes blended over an RGB image
//! the way `ImageDraw.Draw(img, 'RGBA')` blends them, text in a TrueType font, `colorsys`, and the
//! resized JPEGs finstats' image cache holds. The pictures need not match Pillow's pixel for pixel
//! (nothing compares them), only look the same and sit at the same names and sizes.

use ab_glyph::{Font, FontVec, PxScale, ScaleFont};
use image::{RgbImage, imageops::FilterType};
use std::path::PathBuf;

pub type Rgb8 = [u8; 3];

/// Blend `color` at `alpha` (0..=255, fractional for anti-aliased edges) into one pixel.
fn blend(img: &mut RgbImage, x: i64, y: i64, color: Rgb8, alpha: f32) {
    if x < 0 || y < 0 || x >= img.width() as i64 || y >= img.height() as i64 || alpha <= 0.0 {
        return;
    }
    let a = (alpha / 255.0).min(1.0);
    let p = img.get_pixel_mut(x as u32, y as u32);
    for (c, want) in p.0.iter_mut().zip(color) {
        *c = (*c as f32 * (1.0 - a) + want as f32 * a).round() as u8;
    }
}

/// Fill every pixel whose centre passes `inside`, within a Pillow-style inclusive box.
fn fill(img: &mut RgbImage, bbox: (i64, i64, i64, i64), color: Rgb8, alpha: f32, inside: impl Fn(f64, f64) -> bool) {
    let (x0, y0, x1, y1) = bbox;
    for y in y0.max(0)..=y1.min(img.height() as i64 - 1) {
        for x in x0.max(0)..=x1.min(img.width() as i64 - 1) {
            if inside(x as f64 + 0.5, y as f64 + 0.5) {
                blend(img, x, y, color, alpha);
            }
        }
    }
}

fn in_ellipse(bbox: (i64, i64, i64, i64), px: f64, py: f64) -> bool {
    let (x0, y0, x1, y1) = bbox;
    let (cx, cy) = ((x0 + x1 + 1) as f64 / 2.0, (y0 + y1 + 1) as f64 / 2.0);
    let (rx, ry) = ((x1 - x0 + 1) as f64 / 2.0, (y1 - y0 + 1) as f64 / 2.0);
    let (dx, dy) = ((px - cx) / rx, (py - cy) / ry);
    dx * dx + dy * dy <= 1.0
}

pub fn ellipse(img: &mut RgbImage, bbox: (i64, i64, i64, i64), color: Rgb8, alpha: f32) {
    fill(img, bbox, color, alpha, |x, y| in_ellipse(bbox, x, y));
}

/// Pillow's `pieslice(bbox, 180, 360)`: angles run clockwise from three o'clock, so this is the upper half.
pub fn upper_half_ellipse(img: &mut RgbImage, bbox: (i64, i64, i64, i64), color: Rgb8, alpha: f32) {
    let mid = (bbox.1 + bbox.3 + 1) as f64 / 2.0;
    fill(img, bbox, color, alpha, |x, y| y <= mid && in_ellipse(bbox, x, y));
}

pub fn rectangle(img: &mut RgbImage, bbox: (i64, i64, i64, i64), color: Rgb8, alpha: f32) {
    fill(img, bbox, color, alpha, |_, _| true);
}

pub fn rounded_rectangle(img: &mut RgbImage, bbox: (i64, i64, i64, i64), radius: f64, color: Rgb8, alpha: f32) {
    let (x0, y0, x1, y1) = bbox;
    let (l, t, r, b) = (x0 as f64, y0 as f64, (x1 + 1) as f64, (y1 + 1) as f64);
    fill(img, bbox, color, alpha, |x, y| {
        let cx = x.clamp(l + radius, r - radius);
        let cy = y.clamp(t + radius, b - radius);
        (x - cx).powi(2) + (y - cy).powi(2) <= radius * radius
    });
}

/// A TrueType font at a pixel size meaning what Pillow's `ImageFont.truetype(path, size)` means: the em.
pub struct Face {
    font: FontVec,
    scale: PxScale,
    pub size: f32,
}

impl Face {
    /// A font the tool carries (`include_bytes!`), so the demo data needs no font installed on the machine.
    pub fn from_bytes(name: &str, bytes: &[u8], size: f32) -> crate::Result<Face> {
        let font = FontVec::try_from_vec(bytes.to_vec()).map_err(|e| format!("{name}: {e}"))?;
        let em = font.units_per_em().ok_or("a font without units per em")?;
        let scale = PxScale::from(size * font.height_unscaled() / em);
        Ok(Face { font, scale, size })
    }

    /// Each glyph with its pen position, kerned, the way `textlength` measures and `text` draws.
    fn layout(&self, text: &str) -> (Vec<(ab_glyph::GlyphId, f32)>, f32) {
        let f = self.font.as_scaled(self.scale);
        let mut x = 0.0;
        let mut prev = None;
        let mut out = Vec::new();
        for c in text.chars() {
            let id = f.glyph_id(c);
            if let Some(p) = prev {
                x += f.kern(p, id);
            }
            out.push((id, x));
            x += f.h_advance(id);
            prev = Some(id);
        }
        (out, x)
    }

    pub fn length(&self, text: &str) -> f32 {
        self.layout(text).1
    }

    /// `text` broken into lines no wider than `width`, word by word; a word longer than that stands alone.
    pub fn wrap(&self, text: &str, width: f32) -> Vec<String> {
        let mut lines = Vec::new();
        let mut line = String::new();
        for word in text.split_whitespace() {
            let longer = if line.is_empty() { word.to_string() } else { format!("{line} {word}") };
            if self.length(&longer) > width && !line.is_empty() {
                lines.push(std::mem::replace(&mut line, word.to_string()));
            } else {
                line = longer;
            }
        }
        lines.push(line);
        lines
    }

    /// Draw `text` with its ascender line at `y`, which is where Pillow's default anchor puts it.
    pub fn draw(&self, img: &mut RgbImage, (x, y): (f32, f32), text: &str, color: Rgb8, alpha: f32) {
        let baseline = y + self.font.as_scaled(self.scale).ascent();
        for (id, dx) in self.layout(text).0 {
            let glyph = id.with_scale_and_position(self.scale, ab_glyph::point(x + dx, baseline));
            if let Some(outline) = self.font.outline_glyph(glyph) {
                let b = outline.px_bounds();
                outline.draw(|gx, gy, cov| blend(img, b.min.x as i64 + gx as i64, b.min.y as i64 + gy as i64, color, cov * alpha));
            }
        }
    }
}

/// `img.resize((w, h), LANCZOS).save(path, 'JPEG', quality=88)` for each width, keeping the aspect.
pub fn save_sizes(img: &RgbImage, widths: &[u32], path: impl Fn(u32) -> PathBuf) -> crate::Result {
    for &w in widths {
        let h = (w as u64 * img.height() as u64 / img.width() as u64) as u32;
        let small = image::imageops::resize(img, w, h, FilterType::Lanczos3);
        let file = std::io::BufWriter::new(std::fs::File::create(path(w))?);
        image::codecs::jpeg::JpegEncoder::new_with_quality(file, 88).encode_image(&small)?;
    }
    Ok(())
}

pub fn to8(c: (f64, f64, f64)) -> Rgb8 {
    [(255.0 * c.0) as u8, (255.0 * c.1) as u8, (255.0 * c.2) as u8]
}

/// `colorsys.hls_to_rgb`.
pub fn hls_to_rgb(h: f64, l: f64, s: f64) -> (f64, f64, f64) {
    if s == 0.0 {
        return (l, l, l);
    }
    let m2 = if l <= 0.5 { l * (1.0 + s) } else { l + s - l * s };
    let m1 = 2.0 * l - m2;
    let v = |hue: f64| {
        let hue = hue.rem_euclid(1.0);
        if hue < 1.0 / 6.0 {
            m1 + (m2 - m1) * hue * 6.0
        } else if hue < 0.5 {
            m2
        } else if hue < 2.0 / 3.0 {
            m1 + (m2 - m1) * (2.0 / 3.0 - hue) * 6.0
        } else {
            m1
        }
    };
    (v(h + 1.0 / 3.0), v(h), v(h - 1.0 / 3.0))
}

/// `colorsys.hsv_to_rgb`.
pub fn hsv_to_rgb(h: f64, s: f64, v: f64) -> (f64, f64, f64) {
    if s == 0.0 {
        return (v, v, v);
    }
    let i = (h * 6.0) as i64;
    let f = h * 6.0 - i as f64;
    let (p, q, t) = (v * (1.0 - s), v * (1.0 - s * f), v * (1.0 - s * (1.0 - f)));
    match i.rem_euclid(6) {
        0 => (v, t, p),
        1 => (q, v, p),
        2 => (p, v, t),
        3 => (p, q, v),
        4 => (t, p, v),
        _ => (v, p, q),
    }
}

/// Draws every picture, a share of them on each of up to eight threads, and answers the first failure.
/// Only for pictures that draw from a `Random` of their own: the order they are drawn in changes nothing.
pub fn in_parallel<T: Sync>(pictures: &[T], draw: impl Fn(&T) -> crate::Result + Sync) -> crate::Result {
    let workers = std::thread::available_parallelism().map_or(1, |n| n.get()).min(8);
    let share = pictures.len().div_ceil(workers).max(1);
    let draw = &draw;
    std::thread::scope(|s| {
        let threads: Vec<_> = pictures
            .chunks(share)
            .map(|chunk| s.spawn(move || chunk.iter().try_for_each(|p| draw(p).map_err(|e| e.to_string()))))
            .collect();
        threads.into_iter().try_for_each(|t| t.join().expect("a drawing thread panicked"))
    })?;
    Ok(())
}

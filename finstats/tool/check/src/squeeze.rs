//! `qa-check squeeze <png>…`: a screenshot rewritten in place as a PNG of at most 256 colours. The page screenshots are
//! whole pages, top to bottom, at desktop and phone width, and as they come from the browser they were 20 MB for one set;
//! a screen of finstats is a few dozen flat colours with text, so a palette loses nothing a reader sees and the set is a
//! quarter of that. A picture that already has 256 colours or fewer keeps every pixel exactly; one with more (a poster, a
//! gradient) is fitted with NeuQuant.
use crate::Outcome;

pub fn run(files: &[&str]) -> Outcome {
    if files.is_empty() {
        return Err("name the PNG files to squeeze".into());
    }
    let (mut was, mut now) = (0, 0);
    for file in files {
        let raw = std::fs::read(file).map_err(|e| format!("{file}: {e}"))?;
        let small = squeeze(&raw).map_err(|e| format!("{file}: {e}"))?;
        was += raw.len();
        now += small.len();
        std::fs::write(file, &small).map_err(|e| format!("{file}: {e}"))?;
    }
    Ok(format!("{} file(s), {} KB → {} KB", files.len(), was / 1024, now / 1024))
}

/// A PNG as 256 colours or fewer, the same size.
fn squeeze(png_bytes: &[u8]) -> Result<Vec<u8>, String> {
    let (w, h, rgba) = read_rgba(png_bytes)?;
    let (palette, indices) = exact(&rgba).unwrap_or_else(|| fitted(&rgba));
    let mut out = Vec::new();
    let mut e = png::Encoder::new(&mut out, w, h);
    e.set_color(png::ColorType::Indexed);
    e.set_depth(png::BitDepth::Eight);
    e.set_palette(palette);
    e.set_compression(png::Compression::High);
    // Indices are labels, not intensities: the differences the other filters take mean nothing between them.
    e.set_filter(png::Filter::NoFilter);
    e.write_header().and_then(|mut w| w.write_image_data(&indices)).map_err(|e| e.to_string())?;
    Ok(out)
}

/// Width, height and opaque RGBA pixels; a browser's screenshot has nothing behind it, so alpha is dropped.
fn read_rgba(png_bytes: &[u8]) -> Result<(u32, u32, Vec<u8>), String> {
    let mut d = png::Decoder::new(std::io::Cursor::new(png_bytes));
    d.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut r = d.read_info().map_err(|e| format!("not a PNG: {e}"))?;
    let mut buf = vec![0; r.output_buffer_size().ok_or("the picture is too large")?];
    let f = r.next_frame(&mut buf).map_err(|e| format!("not a PNG: {e}"))?;
    let px = &buf[..f.buffer_size()];
    let rgba = match f.color_type {
        png::ColorType::Rgb => px.as_chunks::<3>().0.iter().flat_map(|&[r, g, b]| [r, g, b, 255]).collect(),
        png::ColorType::Rgba => px.as_chunks::<4>().0.iter().flat_map(|&[r, g, b, _]| [r, g, b, 255]).collect(),
        png::ColorType::Grayscale => px.iter().flat_map(|&g| [g, g, g, 255]).collect(),
        png::ColorType::GrayscaleAlpha => px.as_chunks::<2>().0.iter().flat_map(|&[g, _]| [g, g, g, 255]).collect(),
        png::ColorType::Indexed => return Err("an indexed PNG survived EXPAND".into()),
    };
    Ok((f.width, f.height, rgba))
}

/// The picture's own colours as the palette, when there are 256 or fewer: nothing is approximated.
fn exact(rgba: &[u8]) -> Option<(Vec<u8>, Vec<u8>)> {
    let mut slot = std::collections::HashMap::new();
    let mut palette = Vec::new();
    let mut indices = Vec::with_capacity(rgba.len() / 4);
    for p in rgba.as_chunks::<4>().0 {
        let next = slot.len();
        let i = *slot.entry([p[0], p[1], p[2]]).or_insert(next);
        if i == next {
            if next == 256 {
                return None;
            }
            palette.extend_from_slice(&p[..3]);
        }
        indices.push(i as u8);
    }
    Some((palette, indices))
}

/// 256 colours fitted to the picture by NeuQuant (sample factor 3: a page is worth a careful fit, and it takes a second).
fn fitted(rgba: &[u8]) -> (Vec<u8>, Vec<u8>) {
    let nq = color_quant::NeuQuant::new(3, 256, rgba);
    (nq.color_map_rgb(), rgba.as_chunks::<4>().0.iter().map(|p| nq.index_of(p) as u8).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn encode(w: u32, h: u32, rgb: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        let mut e = png::Encoder::new(&mut out, w, h);
        e.set_color(png::ColorType::Rgb);
        e.set_depth(png::BitDepth::Eight);
        e.write_header().unwrap().write_image_data(rgb).unwrap();
        out
    }

    /// (width, height, colour type, pixels as RGB)
    fn decode(bytes: &[u8]) -> (u32, u32, png::ColorType, Vec<u8>) {
        let mut d = png::Decoder::new(std::io::Cursor::new(bytes));
        d.set_transformations(png::Transformations::EXPAND);
        let mut r = d.read_info().unwrap();
        let stored = r.info().color_type;
        let mut buf = vec![0; r.output_buffer_size().unwrap()];
        let f = r.next_frame(&mut buf).unwrap();
        assert_eq!(f.color_type, png::ColorType::Rgb, "expanded to RGB");
        (f.width, f.height, stored, buf[..f.buffer_size()].to_vec())
    }

    #[test]
    fn a_screen_of_few_colours_keeps_every_pixel() {
        // three colours in stripes, like text on a card on the page
        let rgb: Vec<u8> = (0..40 * 30).flat_map(|i| match i % 7 { 0 => [20, 20, 22], 1 | 2 => [230, 230, 235], _ => [139, 92, 246] }).collect();
        let (w, h, kind, pixels) = decode(&squeeze(&encode(40, 30, &rgb)).unwrap());
        assert_eq!((w, h, kind), (40, 30, png::ColorType::Indexed));
        assert_eq!(pixels, rgb, "every pixel as it was");
    }

    #[test]
    fn a_gradient_of_many_colours_comes_out_close() {
        let (w, h) = (256u32, 128u32);
        let rgb: Vec<u8> = (0..h).flat_map(|y| (0..w).flat_map(move |x| [x as u8, (y * 2) as u8, ((x + y) / 2) as u8])).collect();
        let (_, _, kind, pixels) = decode(&squeeze(&encode(w, h, &rgb)).unwrap());
        assert_eq!(kind, png::ColorType::Indexed);
        let worst = pixels.iter().zip(&rgb).map(|(a, b)| a.abs_diff(*b)).max().unwrap();
        assert!(worst <= 24, "no channel more than 24 off, the worst was {worst}");
    }

    #[test]
    fn a_textured_picture_of_many_colours_gets_smaller() {
        // A poster's grain: what makes a screenshot heavy. (A perfectly smooth gradient is the one picture RGB filtering
        // already packs tighter than any palette, so it says nothing about screenshots.)
        let mut seed = 7u32;
        let rgb: Vec<u8> = (0..128 * 128 * 3).map(|_| { seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223); (seed >> 24) as u8 }).collect();
        let before = encode(128, 128, &rgb);
        let after = squeeze(&before).unwrap();
        assert!(after.len() * 2 < before.len(), "{} bytes is not under half of {}", after.len(), before.len());
    }

    #[test]
    fn a_screenshot_with_an_alpha_channel_is_read_as_the_opaque_picture_it_is() {
        let mut out = Vec::new();
        let mut e = png::Encoder::new(&mut out, 2, 1);
        e.set_color(png::ColorType::Rgba);
        e.set_depth(png::BitDepth::Eight);
        e.write_header().unwrap().write_image_data(&[10, 20, 30, 255, 200, 100, 50, 255]).unwrap();
        assert_eq!(decode(&squeeze(&out).unwrap()).3, vec![10, 20, 30, 200, 100, 50]);
    }

    #[test]
    fn something_that_is_not_a_png_is_refused() {
        assert!(squeeze(b"not a picture").is_err());
    }
}

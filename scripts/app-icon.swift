import AppKit
import QuartzCore

// Preserve the supplied original; only apply the macOS icon mask and safe margins.
let root = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
let original = root.appendingPathComponent("_문서/앱아이콘_원본.jpg")
let source = CGImageSourceCreateWithURL(original as CFURL, nil)!
let image = CGImageSourceCreateImageAtIndex(source, 0, nil)!
let output = root.appendingPathComponent("_작업/Studio.iconset")
try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
let layer = CALayer()
layer.contents = image
layer.masksToBounds = true
layer.cornerCurve = .continuous
layer.cornerRadius = 186
layer.bounds = CGRect(x: 0, y: 0, width: 824, height: 824)
let context = CGContext(data: nil, width: 1024, height: 1024, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
context.interpolationQuality = .high
context.translateBy(x: 100, y: 100)
layer.render(in: context)
let master = context.makeImage()!
for size in [16, 32, 128, 256, 512] {
    for factor in [1, 2] {
        let px = size * factor
        let dest = CGContext(data:nil, width:px, height:px, bitsPerComponent:8, bytesPerRow:0, space:master.colorSpace!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        dest.interpolationQuality = .high
        dest.draw(master, in:CGRect(x:0,y:0,width:px,height:px))
        let file = "icon_\(size)x\(size)" + (factor == 2 ? "@2x" : "") + ".png"
        let data = NSBitmapImageRep(cgImage:dest.makeImage()!).representation(using:.png, properties:[:])!
        try data.write(to:output.appendingPathComponent(file))
        if px == 256 { try data.write(to: root.appendingPathComponent("public/studio.png")) }
        if px == 128 { try data.write(to: root.appendingPathComponent("src-tauri/icons/icon.png")) }
    }
}

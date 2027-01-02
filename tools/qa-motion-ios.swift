// Offline decode on the runner, never an injected display link. simctl capture
// cadence is not app-render FPS: the recorder can coalesce or repeat updates.
import AVFoundation
import Foundation

enum CaptureError: Error { case noVideo, notReadable, badSample, incomplete }

func decode(_ file: String) throws {
    let asset = AVURLAsset(url: URL(fileURLWithPath: file))
    let reader = try AVAssetReader(asset: asset)
    guard let track = asset.tracks(withMediaType: .video).first else { throw CaptureError.noVideo }
    let output = AVAssetReaderTrackOutput(track: track, outputSettings: [
        kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA
    ])
    output.alwaysCopiesSampleData = false
    reader.add(output)
    guard reader.startReading() else { throw CaptureError.notReadable }
    var previous = [UInt8]()
    var ptsList = [Double]()
    var csv = "pts_seconds,mean_abs_rgb_delta\n"
    // Sample two narrow side strips in the middle half, avoiding the status
    // bar, central welcome text and composer. This is a screen proxy: inspect
    // the PNGs for foreground occlusion, and compare with Reduce Motion.
    while let sample = output.copyNextSampleBuffer() {
        let pts = CMSampleBufferGetPresentationTimeStamp(sample).seconds
        guard pts.isFinite, let image = CMSampleBufferGetImageBuffer(sample) else { throw CaptureError.badSample }
        ptsList.append(pts)
        CVPixelBufferLockBaseAddress(image, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(image, .readOnly) }
        let pixels = CVPixelBufferGetBaseAddress(image)!.assumingMemoryBound(to: UInt8.self)
        let w = CVPixelBufferGetWidth(image), h = CVPixelBufferGetHeight(image)
        let row = CVPixelBufferGetBytesPerRow(image)
        var current = [UInt8]()
        var delta = 0
        for y in stride(from: h/4, to: 3*h/4, by: 8) {
            for x in stride(from: 0, to: w/8, by: 8) {
                for col in [x, w - 1 - x] {
                    for channel in 0..<3 {
                        let value = pixels[y * row + col * 4 + channel]
                        if !previous.isEmpty { delta += abs(Int(value) - Int(previous[current.count])) }
                        current.append(value)
                    }
                }
            }
        }
        let change = previous.isEmpty ? "" : String(Double(delta) / Double(current.count))
        csv += "\(pts),\(change)\n"
        previous = current
    }
    guard reader.status == .completed, !previous.isEmpty else { throw CaptureError.incomplete }
    try csv.write(toFile: file + ".csv", atomically: true, encoding: .utf8)
    let gaps = zip(ptsList.dropFirst(), ptsList).map { ($0.0 - $0.1) * 1000 }.sorted()
    let name = URL(fileURLWithPath: file).lastPathComponent
    print(name, "decoded frames:", ptsList.count)
    if !gaps.isEmpty {
        print(name, "simctl PTS gaps (ms), median / p95 / max:",
              gaps[gaps.count / 2], gaps[(gaps.count - 1) * 95 / 100], gaps.last!)
    }
}

// One incomplete recording must not suppress evidence from later phases.
var failed = false
for file in CommandLine.arguments.dropFirst() {
    do { try decode(file) }
    catch {
        failed = true
        print(URL(fileURLWithPath: file).lastPathComponent, "decode failed:", error)
    }
}
if failed { exit(1) }

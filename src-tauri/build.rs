use std::{env, path::PathBuf, process::Command};

fn swift_voice() {
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let arch = match env::var("CARGO_CFG_TARGET_ARCH").as_deref() {
        Ok("aarch64") => "arm64",
        Ok("x86_64") => "x86_64",
        _ => panic!("Unknown macOS architecture"),
    };
    let sources = [
        "../third_party/open-skydive/VoiceInput.swift",
        "src/dictation.swift",
    ];
    for source in sources {
        println!("cargo:rerun-if-changed={source}");
    }
    let compiler = Command::new("xcrun")
        .args(["--find", "swiftc"])
        .output()
        .expect("Xcode command line tools");
    assert!(compiler.status.success());
    let tool = PathBuf::from(String::from_utf8(compiler.stdout).unwrap().trim());
    let runtime = tool
        .parent()
        .unwrap()
        .parent()
        .unwrap()
        .join("lib/swift/macosx");
    let object = out.join("StudioVoice.o");
    let compile = Command::new("xcrun")
        .args(["--sdk", "macosx", "swiftc"])
        .args([
            "-parse-as-library",
            "-swift-version",
            "5",
            "-O",
            "-whole-module-optimization",
            "-module-name",
            "StudioVoice",
            "-target",
            &format!("{arch}-apple-macosx13.0"),
            "-module-cache-path",
        ])
        .arg(out.join("swift-cache"))
        .args(sources)
        .args(["-emit-object", "-o"])
        .arg(&object)
        .status()
        .expect("Swift compiler");
    assert!(compile.success(), "Swift voice module failed");
    println!("cargo:rustc-link-search=native={}", runtime.display());
    println!("cargo:rustc-link-search=native=/usr/lib/swift");
    cc::Build::new().object(object).compile("ys_voice");
}

fn main() {
    swift_voice();
    println!("cargo:rerun-if-changed=src/mac.m");
    println!("cargo:rerun-if-changed=src/quick_chat.m");
    println!("cargo:rerun-if-changed=src/captions.m");
    let mut native = cc::Build::new();
    if env::var_os("CARGO_FEATURE_APP_QA").is_some() {
        native.define("STUDIO_QA", None);
    }
    native
        .file("src/mac.m")
        .file("src/quick_chat.m")
        .file("src/captions.m")
        .flag("-fobjc-arc")
        .flag("-fblocks")
        .compile("ys_mac");
    for name in [
        "Cocoa",
        "Speech",
        "AVFoundation",
        "ImageIO",
        "CoreGraphics",
        "CoreText",
        "CoreMedia",
        "ServiceManagement",
        "UserNotifications",
        "QuartzCore",
        "WebKit",
    ] {
        println!("cargo:rustc-link-lib=framework={name}");
    }
    tauri_build::build()
}

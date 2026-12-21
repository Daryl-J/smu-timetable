#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""南医大课表 · 安卓 APK 一键重建脚本（不用 Gradle）。

做的事情和 Gradle 一样的顺序，只是全部显式写出来：

    拷贝网页资源 -> 生成图标 -> aapt2 compile/link（资源 + manifest + assets）
    -> javac -> d8（dex）-> 塞进 apk -> zipalign -> apksigner

用法（在任意目录都行）：

    python android/build_apk.py

产物：项目根目录下的 ``南医大课表.apk``（v1+v2 已签名，可直接安装）。

前置条件：android/sdk 下要有 JDK 的 java/javac/keytool，以及
build-tools（aapt2/d8/zipalign/apksigner）和 platforms/android-34/android.jar。
第一次准备工具链的方式见 android/README.md。
"""

from __future__ import annotations

import hashlib
import os
import re
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

# --------------------------------------------------------------------------- 常量

ANDROID_DIR = Path(__file__).resolve().parent
PROJECT_DIR = ANDROID_DIR.parent
BUILD_DIR = ANDROID_DIR / "build"
OUT_APK = PROJECT_DIR / "南医大课表.apk"

SDK_DIR = ANDROID_DIR / "sdk"
# JDK：优先用 SDK 目录下的 jdk/（本机解压版），其次用系统 JAVA_HOME。
JDK_DIR_CANDIDATES = [SDK_DIR / "jdk"]

BUILD_TOOLS_DIR = SDK_DIR / "build-tools" / "android-14"
PLATFORM_JAR = SDK_DIR / "platforms" / "android-34" / "android.jar"

MANIFEST = ANDROID_DIR / "AndroidManifest.xml"
RES_DIR = ANDROID_DIR / "res"
SRC_DIR = ANDROID_DIR / "src"
def _resolve_keystore():
    """签名密钥**不放在项目里**（项目会整包发布，密钥会被公开下载）。
    查找顺序：环境变量 SMU_KEYSTORE -> ~/smu-android-sdk/keystore.jks -> 项目内（仅兼容旧布局）。
    小于 1KB 的文件视为占位文件，直接跳过。"""
    cands = []
    env_ks = os.environ.get("SMU_KEYSTORE")
    if env_ks:
        cands.append(Path(env_ks))
    cands.append(Path.home() / "smu-android-sdk" / "keystore.jks")
    cands.append(ANDROID_DIR / "keystore.jks")
    for c in cands:
        try:
            if c.is_file() and c.stat().st_size > 1024:
                return c
        except OSError:
            pass
    return ANDROID_DIR / "keystore.jks"      # 都没有 -> ensure_keystore 会新建一个


KEYSTORE = _resolve_keystore()

KEY_ALIAS = os.environ.get("SMU_KEY_ALIAS", "smu")
STORE_PASS = os.environ.get("SMU_KEYSTORE_PASS", "")
KEY_PASS = os.environ.get("SMU_KEY_PASS") or STORE_PASS

MIN_SDK = "21"
TARGET_SDK = "34"

# 打进去的网页资源：(源, assets 里的相对路径)
# 网页 head 里还引用了 icon-180.png / favicon.ico，一并内嵌，避免 file:// 下 404。
ASSET_FILES = [
    (PROJECT_DIR / "index.html", "index.html"),
    (PROJECT_DIR / "icon-180.png", "icon-180.png"),
    (PROJECT_DIR / "favicon.ico", "favicon.ico"),
]
ASSET_DIRS = [
    (PROJECT_DIR / "vendor", "vendor"),
]

# 各密度图标尺寸
ICON_SIZES = {
    "mipmap-mdpi": 48,
    "mipmap-hdpi": 72,
    "mipmap-xhdpi": 96,
    "mipmap-xxhdpi": 144,
    "mipmap-xxxhdpi": 192,
}


# --------------------------------------------------------------------------- 工具函数


def log(msg: str) -> None:
    print(f"[build] {msg}", flush=True)


def die(msg: str) -> "None":
    print(f"\n[build] 失败：{msg}\n", file=sys.stderr, flush=True)
    sys.exit(1)


def resolve_sdk() -> Path:
    """定位 Android SDK 工具链根目录。

    查找顺序：环境变量 ``SMU_ANDROID_SDK`` → ``android/sdk`` → ``~/smu-android-sdk``。
    这样工具链既可以放在项目里（默认，方便直接跑），也可以在需要把
    ``android/sdk``（约 580 MB）排除出发布包时挪到项目外面。
    """
    global SDK_DIR, BUILD_TOOLS_DIR, PLATFORM_JAR, JDK_DIR_CANDIDATES
    env_sdk = os.environ.get("SMU_ANDROID_SDK")
    candidates = ([Path(env_sdk)] if env_sdk else []) + [
        ANDROID_DIR / "sdk",
        Path.home() / "smu-android-sdk",
    ]
    tried = []
    for cand in candidates:
        tried.append(str(cand))
        bt_root = cand / "build-tools"
        pf_root = cand / "platforms"
        if not bt_root.is_dir() or not pf_root.is_dir():
            continue
        bt_dirs = [
            d for d in sorted(bt_root.iterdir())
            if (d / "aapt2.exe").exists() or (d / "aapt2").exists()
        ]
        platform_jars = sorted(pf_root.glob("*/android.jar"))
        if not bt_dirs or not platform_jars:
            continue
        SDK_DIR = cand
        BUILD_TOOLS_DIR = bt_dirs[-1]
        PLATFORM_JAR = platform_jars[-1]
        JDK_DIR_CANDIDATES = [cand / "jdk"]
        return cand
    die(
        "找不到 Android SDK 工具链（需要 build-tools/*/aapt2 与 platforms/*/android.jar）。\n"
        "已尝试：\n  " + "\n  ".join(tried) + "\n"
        "可以设置环境变量 SMU_ANDROID_SDK 指向工具链根目录；下载地址见 android/README.md。"
    )
    raise AssertionError("unreachable")


def find_jdk() -> Path:
    """返回 JDK 根目录（里面有 bin/java.exe）。"""
    for cand in JDK_DIR_CANDIDATES:
        if (cand / "bin" / "javac.exe").exists() or (cand / "bin" / "javac").exists():
            return cand
    java_home = os.environ.get("JAVA_HOME")
    if java_home and (Path(java_home) / "bin" / "javac.exe").exists():
        return Path(java_home)
    found = shutil.which("javac")
    if found:
        return Path(found).resolve().parent.parent
    die(
        "找不到 JDK。请把 JDK 21 解压到 android/sdk/jdk（要能看到 android/sdk/jdk/bin/javac.exe），"
        "或设置环境变量 JAVA_HOME。"
    )
    raise AssertionError("unreachable")


def tool_env(jdk: Path) -> dict:
    """构造带 java 的子进程环境变量。"""
    env = dict(os.environ)
    bin_dir = str(jdk / "bin")
    env["JAVA_HOME"] = str(jdk)
    env["PATH"] = bin_dir + os.pathsep + env.get("PATH", "")
    # 统一输出，避免中文路径在 GBK 控制台下炸掉
    env["PYTHONIOENCODING"] = "utf-8"
    return env


def run(cmd: list, env: dict, cwd: Path | None = None, quiet: bool = False) -> str:
    """跑一个外部命令，失败就带着输出一起报错。"""
    printable = " ".join(str(c) for c in cmd)
    if not quiet:
        log("$ " + printable)
    proc = subprocess.run(
        [str(c) for c in cmd],
        cwd=str(cwd) if cwd else None,
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    out = proc.stdout or ""
    if proc.returncode != 0:
        print(out, file=sys.stderr)
        die(f"命令执行失败（exit={proc.returncode}）：{printable}")
    return out


def tool(name: str) -> Path:
    """定位 build-tools 里的可执行文件（Windows 上可能是 .bat 也可能是 .exe）。"""
    suffixes = [".bat", ".exe", ".cmd", ""] if os.name == "nt" else ["", ".sh"]
    for suffix in suffixes:
        candidate = BUILD_TOOLS_DIR / (name + suffix)
        if candidate.exists():
            return candidate
    die(f"找不到工具 {name}（目录 {BUILD_TOOLS_DIR}）")
    raise AssertionError("unreachable")


def jdk_tool(jdk: Path, name: str) -> Path:
    exe = jdk / "bin" / (name + (".exe" if os.name == "nt" else ""))
    if not exe.exists():
        die(f"找不到 JDK 工具 {exe}")
    return exe


def require_tools(jdk: Path) -> None:
    """冒烟检查：缺什么就直接说清楚。"""
    missing = []
    for name in ("java", "javac", "keytool"):
        exe = jdk / "bin" / (name + (".exe" if os.name == "nt" else ""))
        if not exe.exists():
            missing.append(str(exe))
    for name in ("aapt2", "d8", "zipalign", "apksigner"):
        suffixes = [".bat", ".exe", ""] if os.name == "nt" else ["", ".sh"]
        if not any((BUILD_TOOLS_DIR / (name + s)).exists() for s in suffixes):
            missing.append(f"{BUILD_TOOLS_DIR}/{name}[.bat|.exe]")
    if not PLATFORM_JAR.exists():
        missing.append(str(PLATFORM_JAR))
    if missing:
        die("工具链不全，缺少：\n  " + "\n  ".join(missing))


# --------------------------------------------------------------------------- 步骤


def clean() -> None:
    if BUILD_DIR.exists():
        shutil.rmtree(BUILD_DIR)
    BUILD_DIR.mkdir(parents=True, exist_ok=True)


def stage_assets() -> Path:
    """把 index.html + vendor/ 拷进 assets。"""
    assets = BUILD_DIR / "assets"
    assets.mkdir(parents=True, exist_ok=True)
    for src, rel in ASSET_FILES:
        if not src.exists():
            die(f"缺少网页文件：{src}")
        dst = assets / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(src, dst)
        log(f"asset {rel}  {src.stat().st_size / 1024:.0f} KB")
    for src_dir, rel in ASSET_DIRS:
        if not src_dir.is_dir():
            log(f"跳过不存在的目录 {src_dir}")
            continue
        for f in sorted(src_dir.rglob("*")):
            if not f.is_file():
                continue
            dst = assets / rel / f.relative_to(src_dir)
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(f, dst)
            log(f"asset {rel}/{f.relative_to(src_dir).as_posix()}  {f.stat().st_size / 1024:.0f} KB")
    return assets


def make_icons() -> None:
    """从项目根的 icon-512.png 生成各密度 ic_launcher.png。"""
    source = PROJECT_DIR / "icon-512.png"
    if not source.exists():
        die(f"缺少图标源文件：{source}")
    try:
        from PIL import Image  # noqa: WPS433 (延迟导入，缺 Pillow 时报错更清楚)
    except ImportError:
        die("需要 Pillow 来生成图标：python -m pip install pillow")
        raise AssertionError("unreachable")
    with Image.open(source) as im:
        base = im.convert("RGBA")
        for folder, size in ICON_SIZES.items():
            out_dir = RES_DIR / folder
            out_dir.mkdir(parents=True, exist_ok=True)
            icon = base.resize((size, size), Image.LANCZOS)
            icon.save(out_dir / "ic_launcher.png", "PNG", optimize=True)
            log(f"icon {folder}/ic_launcher.png  {size}x{size}")


def compile_resources(env: dict) -> Path:
    """aapt2 compile：把 res/ 编译成扁平的 .flat 集合（打成一个 zip）。"""
    out = BUILD_DIR / "res-compiled.zip"
    run([
        tool("aapt2"),
        "compile", "--dir", RES_DIR, "-o", out,
    ], env)
    return out


def link_resources(env: dict, compiled: Path, assets: Path) -> Path:
    """aapt2 link：生成带 resources.arsc + AndroidManifest.xml + assets 的未签名 APK。"""
    out = BUILD_DIR / "base-unsigned.apk"
    cmd = [
        tool("aapt2"),
        "link",
        "-o", out,
        "-I", PLATFORM_JAR,
        "--manifest", MANIFEST,
        "-A", assets,
        "--min-sdk-version", MIN_SDK,
        "--target-sdk-version", TARGET_SDK,
        "--auto-add-overlay",
        compiled,
    ]
    run(cmd, env)
    return out


def compile_java(env: dict, jdk: Path) -> tuple[list, Path]:
    """javac 编译成 Java 8 字节码（d8 最稳的目标）。"""
    classes_dir = BUILD_DIR / "classes"
    classes_dir.mkdir(parents=True, exist_ok=True)
    sources = sorted(str(p) for p in SRC_DIR.rglob("*.java"))
    if not sources:
        die(f"{SRC_DIR} 下没有 .java 源文件")
    cmd = [
        jdk_tool(jdk, "javac"),
        "-encoding", "UTF-8",
        "--release", "8",
        "-nowarn",
        "-Xlint:-options",
        "-classpath", PLATFORM_JAR,
        "-d", classes_dir,
    ] + sources
    run(cmd, env)
    class_files = sorted(str(p) for p in classes_dir.rglob("*.class"))
    log(f"javac 产出 {len(class_files)} 个 class")
    # JDK 21 的 javac 会给内部类合成构造器写出 name_index=0 的 MethodParameters，
    # build-tools 34 的 d8 解析它时会 NPE（详见 tools/strip_method_parameters.py）。
    stripped = strip_method_parameters(classes_dir)
    log(f"移除 {stripped} 个 MethodParameters 属性（规避 d8 的 NPE）")
    return class_files, classes_dir


def strip_method_parameters(classes_dir: Path) -> int:
    """就地删掉所有 class 文件的 MethodParameters 属性，返回删除个数。"""
    sys.path.insert(0, str(ANDROID_DIR / "tools"))
    try:
        import strip_method_parameters as stripper  # noqa: WPS433
    finally:
        sys.path.pop(0)
    total = 0
    for path in sorted(classes_dir.rglob("*.class")):
        total += stripper.strip_file(path)
    return total


def dex(env: dict, class_files: list) -> Path:
    """d8：class -> classes.dex。"""
    out_dir = BUILD_DIR / "dex"
    out_dir.mkdir(parents=True, exist_ok=True)
    cmd = [
        tool("d8"),
        "--release",
        "--min-api", MIN_SDK,
        "--lib", PLATFORM_JAR,
        "--output", out_dir,
    ] + class_files
    run(cmd, env)
    dex_file = out_dir / "classes.dex"
    if not dex_file.exists():
        die("d8 没生成 classes.dex")
    log(f"classes.dex  {dex_file.stat().st_size / 1024:.0f} KB")
    return dex_file


def assemble(base_apk: Path, dex_file: Path) -> Path:
    """把 classes.dex 塞进 aapt2 的产物里。

    同时保证 resources.arsc 是「不压缩」存放 —— targetSdk 30+ 要求它未压缩且
    4 字节对齐，否则安装时会报 INSTALL_PARSE_FAILED。
    """
    out = BUILD_DIR / "assembled.apk"
    with zipfile.ZipFile(base_apk, "r") as zin:
        names = zin.namelist()
        if "classes.dex" in names:
            names.remove("classes.dex")
        with zipfile.ZipFile(out, "w") as zout:
            for name in names:
                data = zin.read(name)
                info = zipfile.ZipInfo(name, date_time=(2020, 1, 1, 0, 0, 0))
                info.compress_type = zipfile.ZIP_STORED if name == "resources.arsc" else zipfile.ZIP_DEFLATED
                info.external_attr = 0o644 << 16
                zout.writestr(info, data)
            info = zipfile.ZipInfo("classes.dex", date_time=(2020, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            zout.writestr(info, dex_file.read_bytes())
    log(f"assembled  {out.stat().st_size / 1024:.0f} KB")
    return out


def zipalign(env: dict, apk: Path) -> Path:
    out = BUILD_DIR / "aligned.apk"
    run([
        tool("zipalign"),
        "-f", "-p", "4", apk, out,
    ], env)
    return out


def ensure_keystore(jdk: Path, env: dict) -> Path:
    """没有 keystore 就生成一个。同一个 key 必须一直复用，否则老用户无法覆盖安装。"""
    if not STORE_PASS:
        die("未设置环境变量 SMU_KEYSTORE_PASS（请设置 keystore 口令后再构建）")
    if KEYSTORE.exists():
        log(f"复用已有 keystore：{KEYSTORE}")
        return KEYSTORE
    log("生成自签名 keystore（RSA 2048 / 10000 天）…")
    run([
        jdk_tool(jdk, "keytool"),
        "-genkeypair",
        "-keystore", KEYSTORE,
        "-storetype", "PKCS12",
        "-alias", KEY_ALIAS,
        "-keyalg", "RSA",
        "-keysize", "2048",
        "-validity", "10000",
        "-storepass", STORE_PASS,
        "-keypass", KEY_PASS,
        "-dname", "CN=SMU Timetable, OU=Student, O=SMU, L=Guangzhou, ST=Guangdong, C=CN",
    ], env)
    return KEYSTORE


def sign(env: dict, apk: Path) -> None:
    if not STORE_PASS:
        die("未设置环境变量 SMU_KEYSTORE_PASS（请设置 keystore 口令后再签名）")
    tmp = BUILD_DIR / "signed.apk"
    run([
        tool("apksigner"),
        "sign",
        "--ks", KEYSTORE,
        "--ks-key-alias", KEY_ALIAS,
        "--ks-pass", f"pass:{STORE_PASS}",
        "--key-pass", f"pass:{KEY_PASS}",
        "--min-sdk-version", MIN_SDK,
        "--v1-signing-enabled", "true",
        "--v2-signing-enabled", "true",
        "--v3-signing-enabled", "true",
        "--out", tmp,
        apk,
    ], env)
    shutil.copyfile(tmp, OUT_APK)
    log(f"签名完成 -> {OUT_APK}")


def verify(env: dict) -> None:
    out = run([
        tool("apksigner"),
        "verify", "--verbose", "--print-certs", OUT_APK,
    ], env)
    print(out.strip())
    digest = hashlib.sha256(OUT_APK.read_bytes()).hexdigest()
    size_kb = OUT_APK.stat().st_size / 1024
    log(f"APK 体积 {size_kb:.0f} KB   文件 SHA-256 {digest[:32]}…")


def read_manifest_meta() -> tuple[str, str]:
    """从 AndroidManifest.xml 里读 package / versionName，只用于打印。"""
    text = MANIFEST.read_text(encoding="utf-8")
    pkg = re.search(r'package="([^"]+)"', text)
    ver = re.search(r'android:versionName="([^"]+)"', text)
    return (pkg.group(1) if pkg else "?"), (ver.group(1) if ver else "?")


# --------------------------------------------------------------------------- main


def main() -> None:
    pkg, ver = read_manifest_meta()
    log(f"目标包名 {pkg}  版本 {ver}  minSdk {MIN_SDK}  targetSdk {TARGET_SDK}")
    resolve_sdk()
    jdk = find_jdk()
    env = tool_env(jdk)
    require_tools(jdk)
    log(f"SDK      {SDK_DIR}")
    log(f"JDK      {jdk}")
    log(f"build-tools {BUILD_TOOLS_DIR}")
    log(f"platform {PLATFORM_JAR}")

    clean()
    assets = stage_assets()
    make_icons()
    compiled = compile_resources(env)
    base_apk = link_resources(env, compiled, assets)
    class_files, _ = compile_java(env, jdk)
    dex_file = dex(env, class_files)
    assembled = assemble(base_apk, dex_file)
    aligned = zipalign(env, assembled)
    ensure_keystore(jdk, env)
    sign(env, aligned)
    verify(env)
    log("全部完成 ✅")


if __name__ == "__main__":
    main()

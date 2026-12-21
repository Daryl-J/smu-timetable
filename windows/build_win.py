# -*- coding: utf-8 -*-
"""Build zero-dependency Windows portable package for smu-timetable.

Uses Windows built-in .NET Framework 4.x csc.exe (no Visual Studio / Electron / Tauri required).
Usage: python windows/build_win.py [--online-url https://kb.example.com/] [--out smu-timetable-windows-portable.zip]
"""
import argparse
import os
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

WIN_DIR = Path(__file__).resolve().parent
ROOT_DIR = WIN_DIR.parent
CSC = Path(r"C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe")


def find_csc() -> Path:
    if CSC.is_file():
        return CSC
    alt = Path(r"C:\Windows\Microsoft.NET\Framework\v4.0.30319\csc.exe")
    if alt.is_file():
        return alt
    raise SystemExit("未找到 .NET Framework 4.x csc.exe，请在 Windows 10/11 上运行")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", default=str(ROOT_DIR), help="包含 index.html / vendor / icon 的源目录")
    ap.add_argument("--online-url", default="", help="可选：写入 online.txt 的在线版地址")
    ap.add_argument("--out", default=str(ROOT_DIR / "smu-timetable-windows-portable.zip"), help="输出 zip 路径")
    args = ap.parse_args()

    src_dir = Path(args.src).resolve()
    out_zip = Path(args.out).resolve()
    build_dir = WIN_DIR / "build"
    pkg_dir = build_dir / "SMU-Timetable"

    if build_dir.exists():
        shutil.rmtree(build_dir)
    app_dir = pkg_dir / "app"
    app_dir.mkdir(parents=True)

    exe_path = pkg_dir / "SMU-Timetable.exe"
    ico_path = src_dir / "favicon.ico"
    csc = find_csc()

    cmd = [
        str(csc),
        "/nologo",
        "/target:winexe",
        "/optimize+",
        "/platform:anycpu",
        f"/out:{exe_path}",
        "/r:System.dll",
        "/r:System.Drawing.dll",
        "/r:System.Windows.Forms.dll",
    ]
    if ico_path.is_file():
        cmd.append(f"/win32icon:{ico_path}")
    cmd.append(str(WIN_DIR / "Launcher.cs"))

    print("[win] compiling:", " ".join(cmd))
    subprocess.check_call(cmd)

    # Copy web assets into app/
    for name in (
        "index.html",
        "version.json",
        "manifest.json",
        "favicon.ico",
        "icon-180.png",
        "icon-192.png",
        "icon-192-maskable.png",
        "icon-512.png",
        "icon-512-maskable.png",
    ):
        f = src_dir / name
        if f.is_file():
            shutil.copy2(f, app_dir / name)

    vendor_src = src_dir / "vendor"
    if vendor_src.is_dir():
        shutil.copytree(vendor_src, app_dir / "vendor")

    if args.online_url.strip():
        (pkg_dir / "online.txt").write_text(args.online_url.strip() + "\n", encoding="utf-8")

    readme = (
        "南医大课表 · Windows 便携版\n"
        "============================\n\n"
        "使用方法：\n"
        "1. 解压整个文件夹到任意位置（如 D:\\Apps\\SMU-Timetable）。\n"
        "2. 双击运行 SMU-Timetable.exe（自动以独立应用窗口打开，无需安装 Python/Node）。\n"
        "3. 右下角系统托盘会出现课表图标：双击重新打开窗口，右键可「退出」或「打开在线版」。\n\n"
        "说明：\n"
        "- 程序仅在本机 127.0.0.1:43831 提供离线静态服务，端口固定以保证导入的课表和自定义壁纸（IndexedDB）永久保留。\n"
        "- 首次运行若 Windows SmartScreen 提示「已保护你的电脑」，点击「更多信息」→「仍要运行」即可。\n"
        "- 若不想运行 .exe，也可直接用 Edge/Chrome 打开在线版或在浏览器菜单选择「应用 → 将此站点作为应用安装」。\n"
    )
    (pkg_dir / "使用说明.txt").write_text(readme, encoding="utf-8")

    if out_zip.exists():
        out_zip.unlink()
    with zipfile.ZipFile(out_zip, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for file_path in sorted(pkg_dir.rglob("*")):
            if file_path.is_file():
                arcname = file_path.relative_to(build_dir).as_posix()
                zf.write(file_path, arcname)

    size_kb = out_zip.stat().st_size / 1024
    print(f"[win] exe: {exe_path.stat().st_size} bytes")
    print(f"[win] zip: {out_zip} ({size_kb:.1f} KB)")


if __name__ == "__main__":
    main()

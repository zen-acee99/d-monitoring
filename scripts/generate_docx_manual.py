import os
import re
import io
from PIL import Image as PILImage
from docx import Document
from docx.shared import Inches, Pt, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.oxml import OxmlElement, parse_xml
from docx.oxml.ns import nsdecls, qn

def safe_add_picture(paragraph_or_run, img_path, width=None):
    try:
        with PILImage.open(img_path) as im:
            buf = io.BytesIO()
            if im.mode in ("RGBA", "LA", "P"):
                im.save(buf, format="PNG")
            else:
                im_rgb = im.convert("RGB")
                im_rgb.save(buf, format="JPEG", quality=95)
            buf.seek(0)
            if hasattr(paragraph_or_run, "add_picture"):
                return paragraph_or_run.add_picture(buf, width=width)
            else:
                return paragraph_or_run.add_run().add_picture(buf, width=width)
    except Exception as e:
        print(f"PIL fallback failed for {img_path}: {e}")
        if hasattr(paragraph_or_run, "add_picture"):
            return paragraph_or_run.add_picture(img_path, width=width)
        else:
            return paragraph_or_run.add_run().add_picture(img_path, width=width)

def set_cell_background(cell, fill_hex):
    tcPr = cell._tc.get_or_add_tcPr()
    shd = parse_xml(f'<w:shd {nsdecls("w")} w:fill="{fill_hex}"/>')
    tcPr.append(shd)

def set_cell_margins(cell, top=100, bottom=100, left=150, right=150):
    tcPr = cell._tc.get_or_add_tcPr()
    tcMar = parse_xml(
        f'<w:tcMar {nsdecls("w")}>'
        f'<w:top w:w="{top}" w:type="dxa"/>'
        f'<w:bottom w:w="{bottom}" w:type="dxa"/>'
        f'<w:left w:w="{left}" w:type="dxa"/>'
        f'<w:right w:w="{right}" w:type="dxa"/>'
        f'</w:tcMar>'
    )
    tcPr.append(tcMar)

def add_callout(doc, text, alert_type="NOTE"):
    tbl = doc.add_table(rows=1, cols=1)
    tbl.alignment = WD_TABLE_ALIGNMENT.CENTER
    tbl.autofit = False
    tbl.columns[0].width = Inches(6.5)
    
    cell = tbl.cell(0, 0)
    border_color = "0066CC" if alert_type == "NOTE" else "D97706"
    bg_color = "F0F7FF" if alert_type == "NOTE" else "FFFBEB"
    
    set_cell_background(cell, bg_color)
    set_cell_margins(cell, top=140, bottom=140, left=200, right=200)
    
    # Left border only
    tcPr = cell._tc.get_or_add_tcPr()
    borders = parse_xml(
        f'<w:tcBorders {nsdecls("w")}>'
        f'<w:left w:val="single" w:sz="36" w:space="0" w:color="{border_color}"/>'
        f'<w:top w:val="none"/>'
        f'<w:right w:val="none"/>'
        f'<w:bottom w:val="none"/>'
        f'</w:tcBorders>'
    )
    tcPr.append(borders)
    
    p = cell.paragraphs[0]
    p.paragraph_format.space_before = Pt(2)
    p.paragraph_format.space_after = Pt(2)
    p.paragraph_format.line_spacing = 1.15
    
    r_tag = p.add_run(f"[{alert_type}] ")
    r_tag.bold = True
    r_tag.font.size = Pt(9.5)
    r_tag.font.name = "Segoe UI"
    r_tag.font.color.rgb = RGBColor(0, 75, 150) if alert_type == "NOTE" else RGBColor(180, 80, 0)
    
    r_body = p.add_run(text)
    r_body.font.size = Pt(9.5)
    r_body.font.name = "Segoe UI"
    r_body.font.color.rgb = RGBColor(30, 41, 59)

def build_docx():
    doc = Document()
    
    # Page setup - Standard Letter
    section = doc.sections[0]
    section.page_width = Inches(8.5)
    section.page_height = Inches(11.0)
    section.top_margin = Inches(0.8)
    section.bottom_margin = Inches(0.8)
    section.left_margin = Inches(0.9)
    section.right_margin = Inches(0.9)
    
    # Header & Footer
    footer = section.footer
    f_p = footer.paragraphs[0]
    f_p.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    f_run = f_p.add_run("DICT Region V Monitoring & Operations System | Official User Manual")
    f_run.font.size = Pt(8.5)
    f_run.font.color.rgb = RGBColor(140, 150, 165)
    f_run.font.name = "Segoe UI"
    
    # Title / Cover Banner
    dict_logo = r"C:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring\public\dict-logo.png"
    bp_logo = r"C:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring\public\bagong-pilipinas-logo.png"
    
    tbl_header = doc.add_table(rows=1, cols=2)
    tbl_header.alignment = WD_TABLE_ALIGNMENT.CENTER
    tbl_header.columns[0].width = Inches(5.0)
    tbl_header.columns[1].width = Inches(1.7)
    
    c_left = tbl_header.cell(0, 0)
    c_right = tbl_header.cell(0, 1)
    
    p_inst = c_left.paragraphs[0]
    p_inst.paragraph_format.space_after = Pt(2)
    r_rep = p_inst.add_run("REPUBLIC OF THE PHILIPPINES\n")
    r_rep.font.size = Pt(8.5)
    r_rep.font.name = "Segoe UI"
    r_rep.font.color.rgb = RGBColor(100, 116, 139)
    r_rep.bold = True
    
    r_dict = p_inst.add_run("DEPARTMENT OF INFORMATION AND COMMUNICATIONS TECHNOLOGY\n")
    r_dict.font.size = Pt(11)
    r_dict.font.name = "Segoe UI"
    r_dict.font.color.rgb = RGBColor(11, 45, 102)
    r_dict.bold = True
    
    r_ro = p_inst.add_run("REGIONAL OFFICE NO. V (BICOL REGION)")
    r_ro.font.size = Pt(9.5)
    r_ro.font.name = "Segoe UI"
    r_ro.font.color.rgb = RGBColor(71, 85, 105)
    r_ro.bold = True
    
    p_logo = c_right.paragraphs[0]
    p_logo.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    if os.path.exists(dict_logo):
        safe_add_picture(p_logo, dict_logo, width=Inches(0.9))
    if os.path.exists(bp_logo):
        p_logo.add_run("  ")
        safe_add_picture(p_logo, bp_logo, width=Inches(0.65))
        
    doc.add_paragraph().paragraph_format.space_after = Pt(10)
    
    # Main Title
    p_title = doc.add_paragraph()
    p_title.paragraph_format.space_before = Pt(8)
    p_title.paragraph_format.space_after = Pt(4)
    r_title = p_title.add_run("DICT Region V Monitoring & Operations System")
    r_title.font.size = Pt(22)
    r_title.font.name = "Segoe UI"
    r_title.font.color.rgb = RGBColor(15, 23, 42)
    r_title.bold = True
    
    p_sub = doc.add_paragraph()
    p_sub.paragraph_format.space_before = Pt(0)
    p_sub.paragraph_format.space_after = Pt(14)
    r_sub = p_sub.add_run("Official Comprehensive User Manual & Operations Guide")
    r_sub.font.size = Pt(13)
    r_sub.font.name = "Segoe UI"
    r_sub.font.color.rgb = RGBColor(37, 99, 235)
    r_sub.bold = True
    
    # Metadata bar
    p_meta = doc.add_paragraph()
    p_meta.paragraph_format.space_after = Pt(18)
    r_meta = p_meta.add_run("Version 2.5 • Official Release • Certified for DICT Region V Operations")
    r_meta.font.size = Pt(9)
    r_meta.font.italic = True
    r_meta.font.color.rgb = RGBColor(100, 116, 139)
    
    # Read Markdown content
    md_path = r"C:\Users\Ace\.gemini\antigravity\brain\1b01b64c-6b31-4d10-a765-fcb7ef57f509\DICT_Monitoring_System_User_Manual.md"
    with open(md_path, "r", encoding="utf-8") as f:
        md_text = f.read()
        
    lines = md_text.splitlines()
    i = 0
    in_mermaid = False
    in_table = False
    table_lines = []
    
    screenshot_dir = r"C:\Users\Ace\.gemini\antigravity\brain\1b01b64c-6b31-4d10-a765-fcb7ef57f509\manual_screenshots"
    
    while i < len(lines):
        line = lines[i].strip()
        
        # Skip headers that were manually styled in cover
        if line.startswith("# DICT Region V") or line.startswith("## Official Comprehensive"):
            i += 1
            continue
            
        # Divider
        if line == "---":
            i += 1
            continue
            
        # Mermaid code blocks
        if line.startswith("```mermaid"):
            in_mermaid = True
            i += 1
            continue
        if in_mermaid:
            if line.startswith("```"):
                in_mermaid = False
            i += 1
            continue
            
        # Other code blocks
        if line.startswith("```"):
            i += 1
            while i < len(lines) and not lines[i].strip().startswith("```"):
                p_code = doc.add_paragraph()
                p_code.paragraph_format.left_indent = Inches(0.4)
                p_code.paragraph_format.space_before = Pt(1)
                p_code.paragraph_format.space_after = Pt(1)
                r_c = p_code.add_run(lines[i])
                r_c.font.name = "Consolas"
                r_c.font.size = Pt(8.5)
                r_c.font.color.rgb = RGBColor(51, 65, 85)
                i += 1
            if i < len(lines):
                i += 1
            continue
            
        # Headings
        if line.startswith("## "):
            h_text = line[3:].strip()
            p_h = doc.add_paragraph()
            p_h.paragraph_format.space_before = Pt(16)
            p_h.paragraph_format.space_after = Pt(6)
            p_h.paragraph_format.keep_with_next = True
            r_h = p_h.add_run(h_text)
            r_h.font.size = Pt(14)
            r_h.font.name = "Segoe UI"
            r_h.font.color.rgb = RGBColor(15, 23, 42)
            r_h.bold = True
            i += 1
            continue
            
        if line.startswith("### "):
            h_text = line[4:].strip()
            p_h = doc.add_paragraph()
            p_h.paragraph_format.space_before = Pt(12)
            p_h.paragraph_format.space_after = Pt(4)
            p_h.paragraph_format.keep_with_next = True
            r_h = p_h.add_run(h_text)
            r_h.font.size = Pt(11.5)
            r_h.font.name = "Segoe UI"
            r_h.font.color.rgb = RGBColor(30, 58, 138)
            r_h.bold = True
            i += 1
            continue
            
        # Images: ![Caption](/path/to/img)
        img_match = re.match(r"!\[(.*?)\]\((.*?)\)", line)
        if img_match:
            caption = img_match.group(1)
            raw_path = img_match.group(2).replace("/C:/", "C:/").replace("/", "\\")
            if not os.path.exists(raw_path):
                # Try basename in screenshot_dir
                raw_path = os.path.join(screenshot_dir, os.path.basename(raw_path))
                
            if os.path.exists(raw_path):
                p_img = doc.add_paragraph()
                p_img.alignment = WD_ALIGN_PARAGRAPH.CENTER
                p_img.paragraph_format.space_before = Pt(8)
                p_img.paragraph_format.space_after = Pt(3)
                p_img.paragraph_format.keep_with_next = True
                try:
                    safe_add_picture(p_img, raw_path, width=Inches(6.0))
                except Exception as e:
                    print("Error embedding picture:", raw_path, e)
                    
                p_cap = doc.add_paragraph()
                p_cap.alignment = WD_ALIGN_PARAGRAPH.CENTER
                p_cap.paragraph_format.space_before = Pt(0)
                p_cap.paragraph_format.space_after = Pt(10)
                r_cap = p_cap.add_run(f"Figure: {caption}")
                r_cap.font.name = "Segoe UI"
                r_cap.font.size = Pt(8.5)
                r_cap.font.italic = True
                r_cap.font.color.rgb = RGBColor(100, 116, 139)
            i += 1
            continue
            
        # Callouts (> [!NOTE] or > [!IMPORTANT])
        if line.startswith("> [!"):
            alert_type = "NOTE"
            if "IMPORTANT" in line:
                alert_type = "IMPORTANT"
            elif "TIP" in line:
                alert_type = "TIP"
            callout_text = []
            i += 1
            while i < len(lines) and lines[i].strip().startswith(">"):
                c_line = lines[i].strip()[1:].strip()
                if c_line:
                    callout_text.append(c_line)
                i += 1
            add_callout(doc, " ".join(callout_text), alert_type)
            continue
            
        # Tables: | ... | ... |
        if line.startswith("|") and line.endswith("|"):
            table_lines = [line]
            i += 1
            while i < len(lines) and lines[i].strip().startswith("|") and lines[i].strip().endswith("|"):
                table_lines.append(lines[i].strip())
                i += 1
                
            # Process table
            parsed_rows = []
            for tl in table_lines:
                # Skip divider rows like |---|---|
                if re.match(r"^\|(\s*:?-+:?\s*\|)+$", tl):
                    continue
                cells = [c.strip() for c in tl.strip("|").split("|")]
                parsed_rows.append(cells)
                
            if parsed_rows:
                col_count = len(parsed_rows[0])
                table = doc.add_table(rows=len(parsed_rows), cols=col_count)
                table.alignment = WD_TABLE_ALIGNMENT.CENTER
                table.autofit = True
                
                for r_idx, row_data in enumerate(parsed_rows):
                    for c_idx, cell_value in enumerate(row_data):
                        if c_idx < col_count:
                            cell = table.cell(r_idx, c_idx)
                            set_cell_margins(cell, top=80, bottom=80, left=100, right=100)
                            p_cell = cell.paragraphs[0]
                            p_cell.paragraph_format.space_before = Pt(2)
                            p_cell.paragraph_format.space_after = Pt(2)
                            
                            clean_text = cell_value.replace("**", "").replace("*", "")
                            r_cell = p_cell.add_run(clean_text)
                            r_cell.font.name = "Segoe UI"
                            r_cell.font.size = Pt(9)
                            
                            if r_idx == 0:
                                set_cell_background(cell, "0F4C81")
                                r_cell.bold = True
                                r_cell.font.color.rgb = RGBColor(255, 255, 255)
                            else:
                                if r_idx % 2 == 1:
                                    set_cell_background(cell, "F8FAFC")
                                else:
                                    set_cell_background(cell, "FFFFFF")
                                r_cell.font.color.rgb = RGBColor(30, 41, 59)
                p_sp = doc.add_paragraph()
                p_sp.paragraph_format.space_after = Pt(6)
            continue
            
        # Lists (* or - or 1.)
        list_match = re.match(r"^(\*|-|\d+\.)\s+(.*)", line)
        if list_match:
            bullet = list_match.group(1)
            content = list_match.group(2)
            p_l = doc.add_paragraph()
            p_l.paragraph_format.left_indent = Inches(0.3)
            p_l.paragraph_format.space_before = Pt(1.5)
            p_l.paragraph_format.space_after = Pt(1.5)
            p_l.paragraph_format.line_spacing = 1.15
            
            # Bullet mark
            r_b = p_l.add_run("•  " if bullet in ["*", "-"] else f"{bullet}  ")
            r_b.bold = True
            r_b.font.name = "Segoe UI"
            r_b.font.size = Pt(9.5)
            r_b.font.color.rgb = RGBColor(37, 99, 235)
            
            # Parse bold spans
            parts = re.split(r"(\*\*.*?\*\*)", content)
            for part in parts:
                if part.startswith("**") and part.endswith("**"):
                    r_p = p_l.add_run(part[2:-2])
                    r_p.bold = True
                else:
                    r_p = p_l.add_run(part.replace("`", ""))
                r_p.font.name = "Segoe UI"
                r_p.font.size = Pt(9.5)
                r_p.font.color.rgb = RGBColor(30, 41, 59)
            i += 1
            continue
            
        # Regular paragraph
        if line:
            p = doc.add_paragraph()
            p.paragraph_format.space_before = Pt(3)
            p.paragraph_format.space_after = Pt(3)
            p.paragraph_format.line_spacing = 1.2
            
            parts = re.split(r"(\*\*.*?\*\*)", line)
            for part in parts:
                if part.startswith("**") and part.endswith("**"):
                    r = p.add_run(part[2:-2])
                    r.bold = True
                else:
                    r = p.add_run(part.replace("`", ""))
                r.font.name = "Segoe UI"
                r.font.size = Pt(10)
                r.font.color.rgb = RGBColor(30, 41, 59)
                
        i += 1
        
    # Output file paths
    out_workspace = r"C:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring\DICT_Monitoring_System_User_Manual.docx"
    out_artifact = r"C:\Users\Ace\.gemini\antigravity\brain\1b01b64c-6b31-4d10-a765-fcb7ef57f509\DICT_Monitoring_System_User_Manual.docx"
    
    doc.save(out_workspace)
    doc.save(out_artifact)
    print("SUCCESS: Saved DOCX to:")
    print("1.", out_workspace)
    print("2.", out_artifact)

if __name__ == "__main__":
    build_docx()

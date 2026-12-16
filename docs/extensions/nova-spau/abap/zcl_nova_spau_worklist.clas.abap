"! nova-spau worklist contract 1
"! Nova SPAU support: prints the SPAU worklist, READ ONLY (ADR-0013 of the ARC-1 fork).
"! DOCUMENTATION SAMPLE — ARC-1 never installs it. Basis creates it in the local package $ZNOVA of
"! the development system, see docs_page/nova-spau.md. The nova-spau extension runs it with
"! ctx.run.classRun and screens its active source first: no SUBMIT, COMMIT WORK, database change,
"! background job, dynamic call, SPAU decision/processor/activation API or transport API may appear.
"!
"! Output: one record per line, prefixed NOVA-SPAU| (see src/extensions/nova-spau/contract.ts).
"! The worklist reader is a placeholder until Basis has verified SAP's SPAU_PUBLIC API on the
"! release (VERIFY LIVE): until then the class prints outcome "refused" and reads nothing.
CLASS zcl_nova_spau_worklist DEFINITION PUBLIC FINAL CREATE PUBLIC.
  PUBLIC SECTION.
    INTERFACES if_oo_adt_classrun.

    TYPES:
      BEGIN OF ty_item,
        object_type       TYPE string,
        object_name       TYPE string,
        category          TYPE string,
        adjustment_status TYPE string,
        note              TYPE string,
        transport         TYPE string,
        changed_by        TYPE string,
        changed_on        TYPE string,
      END OF ty_item,
      ty_items TYPE STANDARD TABLE OF ty_item WITH EMPTY KEY.

    CONSTANTS c_service TYPE string VALUE `nova-spau`.
    CONSTANTS c_contract TYPE i VALUE 1.
    CONSTANTS c_local_package TYPE devclass VALUE '$ZNOVA'.
    CONSTANTS c_this_class TYPE seoclsname VALUE 'ZCL_NOVA_SPAU_WORKLIST'.
    CONSTANTS c_max_items TYPE i VALUE 5000.

    "! One item record: NOVA-SPAU|I|{json}. Empty fields are sent as "".
    CLASS-METHODS item_record
      IMPORTING is_item          TYPE ty_item
      RETURNING VALUE(rv_record) TYPE string.

  PRIVATE SECTION.
    "! VERIFY LIVE: set to abap_true only after collect( ) has been implemented and verified on the
    "! release with SAP's SPAU_PUBLIC package interface.
    CONSTANTS c_collector_verified TYPE abap_bool VALUE abap_false.

    CLASS-METHODS json
      IMPORTING iv_value       TYPE string
      RETURNING VALUE(rv_json) TYPE string.
    METHODS collect
      RETURNING VALUE(rt_items) TYPE ty_items.
    METHODS header
      IMPORTING iv_outcome       TYPE string
                iv_message       TYPE string
                iv_total         TYPE i
                iv_truncated     TYPE abap_bool
      RETURNING VALUE(rv_record) TYPE string.
ENDCLASS.


CLASS zcl_nova_spau_worklist IMPLEMENTATION.

  METHOD if_oo_adt_classrun~main.
    DATA lv_own_package TYPE devclass.
    SELECT SINGLE devclass FROM tadir INTO @lv_own_package
      WHERE pgmid = 'R3TR' AND object = 'CLAS' AND obj_name = @c_this_class.
    IF lv_own_package <> c_local_package.
      out->write( header( iv_outcome = `refused` iv_total = 0 iv_truncated = abap_false
                          iv_message = `this class is not in its local package` ) ).
      out->write( `NOVA-SPAU|E|0` ).
      RETURN.
    ENDIF.
    IF c_collector_verified = abap_false.
      out->write( header( iv_outcome = `refused` iv_total = 0 iv_truncated = abap_false
                          iv_message = `SPAU worklist reader not yet verified on this release (VERIFY LIVE)` ) ).
      out->write( `NOVA-SPAU|E|0` ).
      RETURN.
    ENDIF.

    DATA(lt_items) = collect( ).
    DATA(lv_total) = lines( lt_items ).
    DATA(lv_truncated) = xsdbool( lv_total > c_max_items ).
    out->write( header( iv_outcome = `ok` iv_message = `` iv_total = lv_total iv_truncated = lv_truncated ) ).
    DATA(lv_count) = 0.
    LOOP AT lt_items INTO DATA(ls_item).
      IF lv_count >= c_max_items.
        EXIT.
      ENDIF.
      out->write( item_record( ls_item ) ).
      lv_count = lv_count + 1.
    ENDLOOP.
    out->write( |NOVA-SPAU\|E\|{ lv_count }| ).
  ENDMETHOD.

  METHOD collect.
    " VERIFY LIVE (ADR-0013): read the worklist of transaction SPAU through SAP's package interface
    " SPAU_PUBLIC (found on S/4HANA 2023 by docs/research/2026-05-08-spau-programmatic-access.md:
    " IF_SPAU_OBJECT_COLLECTOR, CL_SPAU_OBJECT_COLLECTOR, IF_SPAU_OBJECT_SET_DETAILS). Their methods and
    " types are NOT verified and are not public-released APIs: implement this method on the system,
    " map each worklist entry to ty_item (object type and name, SPAU category such as note / with or
    " without Modification Assistant / enhancement / translation, adjustment status, note number,
    " transport, last changer and date), run the ABAP Unit test, then set c_collector_verified.
    " Read only: never call a processor, decision, reset, activation or transport API here.
    CLEAR rt_items.
  ENDMETHOD.

  METHOD header.
    DATA lv_package TYPE devclass.
    DATA lv_release TYPE c LENGTH 10.
    SELECT SINGLE devclass FROM tadir INTO @lv_package
      WHERE pgmid = 'R3TR' AND object = 'CLAS' AND obj_name = @c_this_class.
    SELECT SINGLE release FROM cvers INTO @lv_release WHERE component = 'SAP_BASIS'.
    DATA(lv_truncated) = COND string( WHEN iv_truncated = abap_true THEN `true` ELSE `false` ).
    rv_record = |NOVA-SPAU\|H\|\{"service":{ json( c_service ) },"contractVersion":{ c_contract },|
      && |"operation":"worklist","servicePackage":{ json( CONV string( lv_package ) ) },|
      && |"outcome":{ json( iv_outcome ) },"message":{ json( iv_message ) },|
      && |"sapRelease":{ json( condense( CONV string( lv_release ) ) ) },|
      && |"total":{ iv_total },"truncated":{ lv_truncated }\}|.
  ENDMETHOD.

  METHOD item_record.
    rv_record = |NOVA-SPAU\|I\|\{"objectType":{ json( is_item-object_type ) },|
      && |"objectName":{ json( is_item-object_name ) },"category":{ json( is_item-category ) },|
      && |"adjustmentStatus":{ json( is_item-adjustment_status ) },"note":{ json( is_item-note ) },|
      && |"transport":{ json( is_item-transport ) },"changedBy":{ json( is_item-changed_by ) },|
      && |"changedOn":{ json( is_item-changed_on ) }\}|.
  ENDMETHOD.

  METHOD json.
    rv_json = |"{ escape( val = iv_value format = cl_abap_format=>e_json_string ) }"|.
  ENDMETHOD.

ENDCLASS.

"! Nova object service: READ-ONLY HTTP handler (ADR-0014 of the ARC-1 fork), contract version 1.
"! DOCUMENTATION SAMPLE — ARC-1 never installs it. Basis creates it in the local package $ZNOVA and
"! attaches it to one HTTP node (SICF). On the ECC source system this handler and ZCL_NOVA_OBJ_READER
"! are the ONLY Nova objects (no write code is installed there).
"!
"!   GET <node>/screens?program=ZPROG                list of screens (generated selection screens excluded)
"!   GET <node>/dynpro?program=ZPROG&screen=0100     one dynpro as asJSON
"!   GET <node>/cua?program=ZPROG                    the GUI status set (CUA) as asJSON
"!
"! Any other path or method is refused (405/404). The node's own authorization (S_ICF) and S_DEVELOP
"! (activity 03) still apply.
CLASS zcl_nova_obj_read_http DEFINITION PUBLIC FINAL CREATE PUBLIC.
  PUBLIC SECTION.
    INTERFACES if_http_extension.
  PRIVATE SECTION.
    CONSTANTS c_handler_class TYPE seoclsname VALUE 'ZCL_NOVA_OBJ_READ_HTTP'.
    METHODS reply
      IMPORTING io_server  TYPE REF TO if_http_server
                iv_package TYPE devclass
                iv_body    TYPE string.
    METHODS refuse
      IMPORTING io_server TYPE REF TO if_http_server
                iv_status TYPE i
                iv_reason TYPE string.
ENDCLASS.


CLASS zcl_nova_obj_read_http IMPLEMENTATION.

  METHOD if_http_extension~handle_request.
    if_http_extension~flow_rc = if_http_extension=>co_flow_ok.
    DATA(lo_reader) = NEW zcl_nova_obj_reader( ).
    DATA(lv_reason) = lo_reader->check_environment( c_handler_class ).
    IF lv_reason IS NOT INITIAL.
      refuse( io_server = server iv_status = 409 iv_reason = lv_reason ).
      RETURN.
    ENDIF.
    IF to_upper( server->request->get_header_field( '~request_method' ) ) <> `GET`.
      refuse( io_server = server iv_status = 405 iv_reason = `read-only service: GET only` ).
      RETURN.
    ENDIF.

    DATA(lv_path) = to_lower( server->request->get_header_field( '~path_info' ) ).
    IF lv_path <> `/screens` AND lv_path <> `/dynpro` AND lv_path <> `/cua`.
      refuse( io_server = server iv_status = 404 iv_reason = `unknown operation` ).
      RETURN.
    ENDIF.

    lv_reason = lo_reader->resolve_parent( EXPORTING iv_program  = server->request->get_form_field( 'program' )
                                                     iv_activity = '03'
                                           IMPORTING es_parent   = DATA(ls_parent) ).
    IF lv_reason IS NOT INITIAL.
      refuse( io_server = server iv_status = 403 iv_reason = lv_reason ).
      RETURN.
    ENDIF.

    DATA lv_body TYPE string.
    CASE lv_path.
      WHEN `/screens`.
        lv_body = lo_reader->list_screens( ls_parent ).
      WHEN `/dynpro`.
        DATA(lv_screen_raw) = condense( server->request->get_form_field( 'screen' ) ).
        IF lv_screen_raw CN '0123456789' OR strlen( lv_screen_raw ) <> 4.
          refuse( io_server = server iv_status = 400 iv_reason = `expected screen=<4 digits>` ).
          RETURN.
        ENDIF.
        DATA(lv_object) = lo_reader->read_dynpro( EXPORTING is_parent = ls_parent
                                                            iv_screen = CONV #( lv_screen_raw )
                                                  IMPORTING ev_reason = lv_reason ).
        IF lv_reason IS NOT INITIAL.
          refuse( io_server = server iv_status = 404 iv_reason = lv_reason ).
          RETURN.
        ENDIF.
        lv_body = |\{"object":{ lv_object }\}|.
      WHEN `/cua`.
        lv_object = lo_reader->read_cua( EXPORTING is_parent = ls_parent IMPORTING ev_reason = lv_reason ).
        IF lv_reason IS NOT INITIAL.
          refuse( io_server = server iv_status = 404 iv_reason = lv_reason ).
          RETURN.
        ENDIF.
        lv_body = |\{"object":{ lv_object }\}|.
    ENDCASE.
    reply( io_server = server iv_package = lo_reader->mv_service_package iv_body = lv_body ).
  ENDMETHOD.

  METHOD reply.
    " The operation body is an object; the envelope members are prepended to it.
    DATA(lv_json) = |\{"service":"{ zcl_nova_obj_reader=>c_service }",| &&
                    |"contractVersion":{ zcl_nova_obj_reader=>c_contract_version },| &&
                    |"servicePackage":{ zcl_nova_obj_reader=>json_string( iv_package ) },| &&
                    substring( val = iv_body off = 1 ).
    io_server->response->set_status( code = 200 reason = `` ).
    io_server->response->set_header_field( name = 'content-type' value = 'application/json; charset=utf-8' ).
    io_server->response->set_header_field( name = 'cache-control' value = 'no-store' ).
    io_server->response->set_cdata( lv_json ).
  ENDMETHOD.

  METHOD refuse.
    DATA(lv_json) = |\{"service":"{ zcl_nova_obj_reader=>c_service }",| &&
                    |"contractVersion":{ zcl_nova_obj_reader=>c_contract_version },| &&
                    |"error":{ zcl_nova_obj_reader=>json_string( iv_reason ) }\}|.
    io_server->response->set_status( code = iv_status reason = `` ).
    io_server->response->set_header_field( name = 'content-type' value = 'application/json; charset=utf-8' ).
    io_server->response->set_cdata( lv_json ).
  ENDMETHOD.

ENDCLASS.
